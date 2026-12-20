import type { PluginRem as Rem, ReactRNPlugin } from '@remnote/plugin-sdk';
import { validDay } from '../core/calendar';
import type { Applied, LabState, Plan, Preferences } from '../domain';
import { scopedKey } from '../remnote/host';

const STORAGE_KEY = 'rollover.v2.labs';
const REMINDER_LIMIT = 250;
export const KEEP_LIMIT = 500;
const READ_BATCH = 32;
const pending = new Map<string, Promise<unknown>>();

function emptyState(): LabState {
	return { reminders: {}, kept: [], dismissed: [] };
}

function validId(id: unknown): id is string {
	return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

function readIds(value: unknown, limit: number): string[] {
	return Array.isArray(value) ? [...new Set(value.filter(validId))].slice(0, limit) : [];
}

function readState(value: unknown): LabState {
	if (!value || typeof value !== 'object') return emptyState();
	const { reminders, kept, dismissed } = value as Partial<LabState>;
	const dates =
		reminders && typeof reminders === 'object' && !Array.isArray(reminders)
			? Object.entries(reminders).filter(
					([id, day]) => validId(id) && typeof day === 'string' && validDay(day)
				)
			: [];
	const dismissedIds = readIds(dismissed, KEEP_LIMIT);
	const ignored = new Set(dismissedIds);
	return {
		reminders: Object.fromEntries(dates.slice(0, REMINDER_LIMIT)),
		kept: readIds(kept, KEEP_LIMIT)
			.filter((id) => !ignored.has(id))
			.slice(0, KEEP_LIMIT - dismissedIds.length),
		dismissed: dismissedIds,
	};
}

export async function loadLabs(plugin: ReactRNPlugin, prefs: Preferences): Promise<LabState> {
	if (!prefs.labs.reminders && !prefs.labs.keep) return emptyState();
	const key = await scopedKey(plugin, STORAGE_KEY);
	await pending.get(key)?.catch(() => undefined);
	const state = readState(await plugin.storage.getSynced(key));
	return {
		reminders: prefs.labs.reminders ? state.reminders : {},
		kept: prefs.labs.keep ? state.kept : [],
		dismissed: prefs.labs.keep ? state.dismissed : [],
	};
}

export async function unfinished(rem: Rem): Promise<boolean> {
	return (await rem.getTodoStatus()) === 'Unfinished';
}

async function closedIds(plugin: ReactRNPlugin, ids: string[]): Promise<Set<string>> {
	const closed = new Set<string>();
	const unique = [...new Set(ids)];
	for (let start = 0; start < unique.length; start += READ_BATCH) {
		const batch = unique.slice(start, start + READ_BATCH);
		const rems = await plugin.rem.findMany(batch);
		if (!rems) continue;
		const observed = await Promise.all(
			rems.map(async (rem) =>
				(await rem.getTodoStatus()) === 'Finished' ? rem._id : undefined
			)
		);
		for (const id of observed) if (id !== undefined) closed.add(id);
	}
	return closed;
}

async function prune(
	plugin: ReactRNPlugin,
	state: LabState,
	reminders: boolean,
	keep: boolean,
	candidates: string[] = []
): Promise<Set<string>> {
	const closed = await closedIds(plugin, [
		...candidates,
		...(reminders ? Object.keys(state.reminders) : []),
		...(keep ? [...state.kept, ...state.dismissed] : []),
	]);
	if (reminders) {
		for (const id of closed) delete state.reminders[id];
	}
	if (keep) {
		state.kept = state.kept.filter((id) => !closed.has(id));
		state.dismissed = state.dismissed.filter((id) => !closed.has(id));
	}
	return closed;
}

async function updateState(
	plugin: ReactRNPlugin,
	update: (state: LabState) => Promise<void>,
	canWrite?: () => Promise<boolean>
): Promise<void> {
	const key = await scopedKey(plugin, STORAGE_KEY);
	const previous = pending.get(key) ?? Promise.resolve();
	const next = previous
		.catch(() => undefined)
		.then(async () => {
			const raw = await plugin.storage.getSynced(key);
			const state = readState(raw);
			const before = JSON.stringify(raw ?? state);
			await update(state);
			if (canWrite && !(await canWrite())) throw new Error('Rollover was interrupted.');
			if (before !== JSON.stringify(state)) await plugin.storage.setSynced(key, state);
		});
	pending.set(key, next);
	try {
		await next;
	} finally {
		if (pending.get(key) === next) pending.delete(key);
	}
}

export async function setReminder(
	plugin: ReactRNPlugin,
	id: string,
	day: string | null
): Promise<void> {
	if (!validId(id) || (day !== null && !validDay(day)))
		throw new Error('Choose a valid reminder date.');
	await updateState(plugin, async (state) => {
		if (day === null) {
			delete state.reminders[id];
			return;
		}
		const rem = await plugin.rem.findOne(id);
		if (!rem || !(await unfinished(rem)))
			throw new Error('Choose an unfinished task to remind you about.');
		if (
			!Object.hasOwn(state.reminders, id) &&
			Object.keys(state.reminders).length >= REMINDER_LIMIT
		) {
			await prune(plugin, state, true, false);
			if (Object.keys(state.reminders).length >= REMINDER_LIMIT) {
				throw new Error(
					`You have ${REMINDER_LIMIT} reminders. Cancel one before setting another.`
				);
			}
		}
		state.reminders = { ...state.reminders, [id]: day };
	});
}

export async function dismissKept(plugin: ReactRNPlugin, id: string): Promise<void> {
	if (!validId(id)) return;
	await updateState(plugin, async (state) => {
		if (!state.kept.includes(id)) return;
		state.kept = state.kept.filter((kept) => kept !== id);
		state.dismissed.push(id);
	});
}

export async function recordKept(
	plugin: ReactRNPlugin,
	prefs: Preferences,
	plan: Plan,
	applied: Applied,
	canWrite?: () => Promise<boolean>
): Promise<void> {
	const { reminders, keep } = prefs.labs;
	if (!reminders && !keep) return;
	const selected = new Set(plan.tasks.map((task) => task.id));
	const placed = new Set(
		[
			...applied.added,
			...applied.moved,
			...applied.skipped
				.filter((item) => item.reason === 'already-present')
				.map((item) => item.id),
		].filter((id): id is string => validId(id) && selected.has(id))
	);

	await updateState(
		plugin,
		async (state) => {
			if (reminders) {
				for (const id of placed) {
					if (Object.hasOwn(state.reminders, id) && state.reminders[id] <= plan.day)
						delete state.reminders[id];
				}
			}
			const closed = await prune(plugin, state, reminders, keep, keep ? [...placed] : []);
			if (keep && placed.size) {
				const ignored = new Set(state.dismissed);
				const open = [...placed].filter((id) => !ignored.has(id) && !closed.has(id));
				state.kept = [...new Set([...state.kept, ...open])].slice(
					0,
					KEEP_LIMIT - state.dismissed.length
				);
			}
		},
		canWrite
	);
}
