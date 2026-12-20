import type { PluginRem as Rem, ReactRNPlugin, RemType } from '@remnote/plugin-sdk';
import { shiftDay, validDay } from '../core/calendar';
import type { LabState, Plan, Preferences, SkipReason, Source, Task } from '../domain';
import { dailyCalendar } from './daily';
import { DAILY_CODE, isBacklinkView, remTitle } from './host';
import { readContainer, ROLLED_CODE } from './ownership';

const PORTAL: RemType.PORTAL = 6;
const OMNI = 'omniRollover';

interface ParentPath {
	rem: Rem;
	id: string;
	parent?: ParentPath;
}

async function taggedRems(plugin: ReactRNPlugin, code: string) {
	const tag = await plugin.powerup.getPowerupByCode(code);
	return { id: tag?._id, rems: (await tag?.taggedRem()) ?? [] };
}

async function inspect(plugin: ReactRNPlugin, rem: Rem) {
	const [excluded, rolled, upcomingView, status] = await Promise.all([
		rem.hasPowerup('doNotRollover'),
		rem.hasPowerup(ROLLED_CODE),
		rem.hasPowerup('rolloverUpcomingV2'),
		rem.getTodoStatus(),
	]);
	const ownership = rolled ? await readContainer(plugin, rem) : undefined;
	return { excluded, rolled, upcomingView, status, ownership };
}

export async function discover(
	plugin: ReactRNPlugin,
	prefs: Preferences,
	day: string,
	labs: LabState,
	includeUpcoming = false
): Promise<{ plan: Plan; upcoming: Task[] }> {
	const [{ id: dailyPowerupId, rems: dailyRems }, { rems: omniRems }, fixed] = await Promise.all([
		taggedRems(plugin, DAILY_CODE),
		taggedRems(plugin, OMNI),
		prefs.destinationId ? plugin.rem.findOne(prefs.destinationId) : undefined,
	]);
	const rems = new Map<string, Rem | undefined>();
	for (const rem of [...omniRems, ...dailyRems]) rems.set(rem._id, rem);
	if (fixed) rems.set(fixed._id, fixed);

	const upcomingEnabled = includeUpcoming && prefs.labs.upcoming;
	const calendar = dailyCalendar(plugin, dailyPowerupId, dailyRems);
	const dailySources = prefs.includeDaily && prefs.lookback > 0;
	const datedDaily =
		!prefs.destinationId || dailySources || upcomingEnabled ? await calendar.list() : [];

	const names = new Map<string, Promise<string>>();
	const details = new Map<string, ReturnType<typeof inspect>>();
	const childReads = new Map<string, Promise<Array<{ id: string; rem?: Rem }>>>();
	async function find(id: string) {
		if (!rems.has(id)) rems.set(id, await plugin.rem.findOne(id));
		return rems.get(id);
	}
	function title(rem: Rem) {
		const found = names.get(rem._id) ?? remTitle(plugin, rem);
		names.set(rem._id, found);
		return found;
	}
	function facts(rem: Rem) {
		const found = details.get(rem._id) ?? inspect(plugin, rem);
		details.set(rem._id, found);
		return found;
	}
	function children(rem: Rem) {
		let found = childReads.get(rem._id);
		if (!found) {
			// The SDK's children property is backed by a lazy cache. The method
			// reads the actual ordered children from RemNote's graph.
			found = rem.getChildrenRem().then((items) => {
				const children = new Map<string, Rem | undefined>();
				for (const child of items) {
					const actual = child.parent === rem._id ? child : undefined;
					children.set(child._id, actual);
					if (actual) rems.set(child._id, actual);
				}
				return Array.from(children, ([id, child]) => ({ id, rem: child }));
			});
			childReads.set(rem._id, found);
		}
		return found;
	}
	async function ancestors(rem: Rem): Promise<Rem[] | undefined> {
		const chain: Rem[] = [];
		const seen = new Set([rem._id]);
		let parentId = rem.parent;
		while (parentId) {
			if (seen.has(parentId)) return;
			seen.add(parentId);
			const parent = await find(parentId);
			if (!parent) return;
			chain.push(parent);
			parentId = parent.parent;
		}
		return chain;
	}

	const today = datedDaily.find((entry) => entry.rem.type !== PORTAL && entry.day === day)?.rem;
	const destination = prefs.destinationId ? fixed : today;
	const destinationId = prefs.destinationId ?? destination?._id;
	const plan: Plan = {
		day,
		destination: {
			id: destinationId,
			title: destination
				? await title(destination)
				: prefs.destinationId
					? 'Saved destination'
					: 'Today',
			kind: prefs.destinationId ? 'fixed' : 'today',
		},
		tasks: [],
		skipped: [],
	};
	const destinationChain = destination ? await ancestors(destination) : [];
	const destinationAncestors = new Set(destinationChain?.map((rem) => rem._id));
	if (
		!destinationChain ||
		(prefs.destinationId && (!fixed || fixed.type === PORTAL || !(await fixed.isDocument())))
	) {
		plan.blocked =
			'The rollover destination is unavailable. Choose a destination or reset to Today.';
	} else if (destination) {
		for (const node of [destination, ...destinationChain]) {
			const { excluded, rolled, upcomingView, status } = await facts(node);
			if (
				excluded ||
				rolled ||
				upcomingView ||
				status === 'Finished' ||
				node.type === PORTAL
			) {
				plan.blocked =
					'The destination is in an excluded, completed or rollover branch. Choose another document or remove the exclusion.';
				break;
			}
		}
	}

	const daysUntilLast = (Date.parse('9999-12-31') - Date.parse(day)) / 86_400_000;
	const upcomingLimit = upcomingEnabled ? shiftDay(day, Math.min(7, daysUntilLast)) : day;
	const firstDay = '0000-01-01';
	const daysSinceFirst = (Date.parse(day) - Date.parse(firstDay)) / 86_400_000;
	const earliest = shiftDay(
		day,
		-Math.min(daysSinceFirst, Math.max(0, Math.floor(prefs.lookback)))
	);
	const reminders = new Map(
		prefs.labs.reminders
			? Object.entries(labs.reminders).filter(([, date]) => validDay(date))
			: []
	);
	const omniIds = new Set(omniRems.map((rem) => rem._id));
	const dailyTasks = new Map<string, Task>();
	const omniTasks = new Map<string, Task>();
	const reminderTasks = new Map<string, Task>();
	const keptTasks = new Map<string, Task>();
	const futureDailyTasks = new Map<string, Task>();
	const futureReminderTasks = new Map<string, Task>();
	const reported = new Set<string>();
	const visitedOmni = new Set<string>();
	const validOmniAncestry = new Map<string, boolean>();
	const omniAncestorBlocks = new Map<string, SkipReason | undefined>();

	async function skip(reason: SkipReason, id: string, rem?: Rem) {
		const key = `${reason}:${id}`;
		if (reported.has(key)) return;
		reported.add(key);
		plan.skipped.push({ reason, id, title: rem ? await title(rem) : undefined });
	}

	async function blocker(rem: Rem, cutoff: string): Promise<SkipReason | undefined> {
		if (rem._id === destinationId || rem.type === PORTAL) return 'protected';
		const { excluded, upcomingView, status, ownership } = await facts(rem);
		if (excluded) return 'excluded';
		if (upcomingView || ownership?.role === 'portal') return 'protected';
		if (status === 'Finished') return 'completed';
		const date = reminders.get(rem._id);
		if (status === 'Unfinished' && date && date > cutoff) return 'deferred';
		if (calendar.has(rem._id)) {
			const dailyDate = await calendar.get(rem._id);
			if (!dailyDate) return 'unavailable';
			if (dailyDate > cutoff) return 'outside-window';
		}
	}

	async function omniAncestorBlocker(root: Rem): Promise<SkipReason | undefined> {
		// Check for an incomplete chain or a cycle before evaluating branch rules.
		// Each verified chain can establish validity for later roots in the same outline.
		const seen = new Set<string>();
		let rem: Rem | undefined = root;
		let valid = false;
		while (rem && !seen.has(rem._id)) {
			const cached = validOmniAncestry.get(rem._id);
			const parentId = rem.parent;
			if (cached !== undefined || !parentId) {
				valid = cached ?? true;
				break;
			}
			seen.add(rem._id);
			rem = await find(parentId);
		}
		for (const id of seen) validOmniAncestry.set(id, valid);
		if (!valid) return 'unavailable';

		// Remember the nearest blocker for each examined ancestor so the order in
		// which tags are returned does not multiply ancestry walks.
		const checked: string[] = [];
		let reason: SkipReason | undefined;
		for (let id = root.parent; id;) {
			if (omniAncestorBlocks.has(id)) {
				reason = omniAncestorBlocks.get(id);
				break;
			}
			const ancestor = rems.get(id);
			if (!ancestor) return 'unavailable';
			checked.push(id);
			reason = await blocker(ancestor, day);
			if (reason) break;
			id = ancestor.parent;
		}
		for (const id of checked) omniAncestorBlocks.set(id, reason);
		return reason;
	}

	const protectedChildren = new Map<string, Promise<boolean>>();
	async function hasProtectedChildren(rem: Rem): Promise<boolean> {
		let result = protectedChildren.get(rem._id);
		if (!result) {
			result = (async () => {
				for (const child of await children(rem)) {
					const next = child.rem;
					if (next && isBacklinkView(next)) continue;
					if (
						!next ||
						next._id === destinationId ||
						next.type === PORTAL ||
						omniIds.has(next._id) ||
						calendar.has(next._id)
					)
						return true;
					const { excluded, rolled, upcomingView, status } = await facts(next);
					if (
						excluded ||
						rolled ||
						upcomingView ||
						(status === 'Unfinished' && reminders.has(next._id)) ||
						(await hasProtectedChildren(next))
					)
						return true;
				}
				return false;
			})();
			protectedChildren.set(rem._id, result);
		}
		return result;
	}

	async function addTask(
		tasks: Map<string, Task>,
		rem: Rem,
		source: Source,
		path: Task['path'],
		due?: string
	) {
		if (tasks.has(rem._id)) return;
		tasks.set(rem._id, {
			id: rem._id,
			title: await title(rem),
			source,
			path,
			parentId: rem.parent ?? undefined,
			action: source.kind === 'daily' && !due && !prefs.portalMode ? 'move' : 'portal',
			due,
		});
	}

	async function walk(
		root: Rem,
		kind: 'daily' | 'omni',
		tasks: Map<string, Task>,
		cutoff: string,
		date?: string
	) {
		const future = cutoff > day;
		// Omni roots share a cutoff. Visit overlapping branches in their existing
		// order so the first root to discover a task still supplies its source.
		const visited = kind === 'omni' ? visitedOmni : new Set<string>();
		if (visited.has(root._id)) return;
		if (kind === 'omni') {
			const reason = await omniAncestorBlocker(root);
			if (reason) {
				await skip(reason, root._id, root);
				return;
			}
		} else {
			const chain = await ancestors(root);
			if (!chain) {
				if (!future) await skip('unavailable', root._id, root);
				return;
			}
			for (const ancestor of chain) {
				const reason = await blocker(ancestor, cutoff);
				if (reason) {
					if (!future) await skip(reason, root._id, root);
					return;
				}
			}
		}
		let source: Source | undefined;
		async function visit(rem: Rem, path?: ParentPath) {
			const id = rem._id;
			if (visited.has(id)) return;
			visited.add(id);
			// A portal has no source tasks of its own. Its visible rows are
			// considered via their real parents or explicit Omni tags.
			if (rem.type === PORTAL) return;
			if (kind === 'daily' && id !== root._id && calendar.has(id)) return;
			const reason = await blocker(rem, cutoff);
			if (reason) {
				if (!future) await skip(reason, id, rem);
				return;
			}
			const { rolled, status, ownership } = await facts(rem);
			// A Daily Doc can itself carry the Todo powerup. Its title is
			// the boundary of the scan, never a Daily Doc task to move.
			if (kind === 'daily' && id === root._id && status === 'Unfinished') {
				if (!future) await skip('daily-title', id, rem);
			} else if (!rolled && status === 'Unfinished') {
				if (!destinationAncestors.has(id) && !(await hasProtectedChildren(rem))) {
					source ??= { id: root._id, title: await title(root), kind, day: date };
					const parents: Task['path'] = [];
					for (let item = path; item; item = item.parent) {
						parents.push({ id: item.id, title: await title(item.rem) });
					}
					await addTask(tasks, rem, source, parents.reverse(), future ? date : undefined);
					return;
				}
				if (!future) await skip('protected', id, rem);
			}
			const structural = ownership?.role === 'section' || ownership?.role === 'source';
			const nextPath =
				id === root._id || structural
					? path
					: { rem, id: ownership?.originalId ?? id, parent: path };
			for (const child of await children(rem)) {
				if (child.rem) await visit(child.rem, nextPath);
				else if (!future) await skip('unavailable', child.id);
			}
		}
		await visit(root);
	}

	const orderedDaily = datedDaily.sort((a, b) => (b.day ?? '').localeCompare(a.day ?? ''));
	for (const { rem, day: date } of orderedDaily) {
		if (dailySources && date && date < day && date >= earliest) {
			await walk(rem, 'daily', dailyTasks, day, date);
		} else if (upcomingEnabled && date && date > day && date <= upcomingLimit) {
			await walk(rem, 'daily', futureDailyTasks, date, date);
		}
	}
	for (const id of omniIds) {
		const rem = rems.get(id);
		if (rem) await walk(rem, 'omni', omniTasks, day);
	}

	async function addExplicit(id: string, kind: 'reminder' | 'kept', scheduled?: string) {
		const rem = await find(id);
		const chain = rem && (await ancestors(rem));
		if (!rem || !chain) {
			if (!scheduled || scheduled <= day) await skip('unavailable', id, rem);
			return;
		}
		// A reminder within a dated document cannot surface before the document's own day.
		const daily = chain.find((parent) => calendar.has(parent._id));
		const date = daily && (await calendar.get(daily._id));
		const due = scheduled && date && date > scheduled ? date : scheduled;
		const future = !!due && due > day;
		if (future && (!upcomingEnabled || due > upcomingLimit)) return;
		const cutoff = due && due > day ? due : day;
		for (const node of [rem, ...chain]) {
			const reason = await blocker(node, cutoff);
			if (reason) {
				if (!future) await skip(reason, id, rem);
				return;
			}
		}
		const { rolled, status } = await facts(rem);
		if (rolled || status !== 'Unfinished') {
			if (!future) await skip(rolled ? 'protected' : 'unavailable', id, rem);
			return;
		}
		if (destinationAncestors.has(id) || (await hasProtectedChildren(rem))) {
			if (!future) await skip('protected', id, rem);
			return;
		}
		let sourceRem = daily;
		if (!sourceRem) {
			for (const node of chain) {
				if (await node.isDocument()) {
					sourceRem = node;
					break;
				}
			}
		}
		sourceRem ??= chain.at(-1) ?? rem;
		const path = [];
		for (const node of chain.slice(0, chain.indexOf(sourceRem)).reverse()) {
			const { ownership } = await facts(node);
			if (ownership?.role !== 'section' && ownership?.role !== 'source') {
				path.push({ id: ownership?.originalId ?? node._id, title: await title(node) });
			}
		}
		const source = { id: sourceRem._id, title: await title(sourceRem), kind, day: date };
		const tasks = future
			? futureReminderTasks
			: kind === 'reminder'
				? reminderTasks
				: keptTasks;
		await addTask(tasks, rem, source, path, due);
	}

	for (const [id, scheduled] of reminders) {
		if (scheduled <= upcomingLimit) await addExplicit(id, 'reminder', scheduled);
	}
	if (prefs.labs.keep) {
		const dismissed = new Set(labs.dismissed);
		for (const id of new Set(labs.kept)) {
			if (
				!dismissed.has(id) &&
				!dailyTasks.has(id) &&
				!omniTasks.has(id) &&
				!reminderTasks.has(id)
			) {
				await addExplicit(id, 'kept');
			}
		}
	}

	for (const id of omniTasks.keys()) {
		if (dailyTasks.delete(id)) await skip('duplicate', id, rems.get(id));
	}
	const selected = new Map([...dailyTasks, ...omniTasks]);
	for (const task of [...reminderTasks.values(), ...keptTasks.values()]) {
		if (!selected.has(task.id)) selected.set(task.id, task);
	}
	for (const task of selected.values()) {
		let parentId = task.parentId;
		while (parentId && !selected.has(parentId))
			parentId = rems.get(parentId)?.parent ?? undefined;
		if (parentId) await skip('duplicate', task.id, rems.get(task.id));
		else plan.tasks.push(task);
	}

	const upcoming = [...new Map([...futureDailyTasks, ...futureReminderTasks]).values()];
	upcoming.sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''));
	return { plan, upcoming };
}
