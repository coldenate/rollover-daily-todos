import type { PluginRem as Rem, ReactRNPlugin, RichTextInterface } from '@remnote/plugin-sdk';
import { dayKey, shiftDay, validDay } from '../core/calendar';
import type { Task } from '../domain';
import { readDailyDay } from '../remnote/daily';
import { DAILY_CODE, isBacklinkView, isPortal } from '../remnote/host';
import { readContainer, ROLLED_CODE } from '../remnote/ownership';
import { hasPersistentPortalLink } from '../remnote/writes';
import { unfinished } from './state';

export const UPCOMING_POWERUP = 'rolloverUpcomingV2';
export const UPCOMING_KEY_SLOT = 'upcomingNode';

const ROOT_KEY = 'section';
const PORTAL_KEY = 'portal';
const GROUP_PREFIX = 'date:';
let lastInsertion: Promise<unknown> = Promise.resolve();

interface Group {
	day: string;
	sourceId: string;
	tasks: Map<string, Task>;
}

interface ExistingGroup {
	section: Rem;
	row: Rem;
	portal?: Rem;
}

async function requireWrite(canWrite?: () => Promise<boolean>): Promise<void> {
	if (canWrite && !(await canWrite())) {
		throw new Error('Upcoming changed or is in use on another device. Refresh and try again.');
	}
}

async function nodeKey(rem: Rem, parentId: string): Promise<string | undefined> {
	if (!(await rem.hasPowerup(UPCOMING_POWERUP))) return;
	const encoded = await rem.getPowerupProperty(UPCOMING_POWERUP, UPCOMING_KEY_SLOT);
	try {
		const marker = JSON.parse(encoded) as {
			id?: string;
			parentId?: string;
			key?: string;
		} | null;
		if (
			marker?.id === rem._id &&
			marker.parentId === parentId &&
			typeof marker.key === 'string'
		) {
			return marker.key;
		}
	} catch {
		// A user-authored or copied value is not sufficient to claim this node.
	}
}

async function ownedChildren(parent: Rem): Promise<Map<string, Rem[]>> {
	const byKey = new Map<string, Rem[]>();
	for (const child of await parent.getChildrenRem()) {
		if (child.parent !== parent._id) continue;
		const key = await nodeKey(child, parent._id);
		if (!key) continue;
		const owned = byKey.get(key) ?? [];
		owned.push(child);
		byKey.set(key, owned);
	}
	return byKey;
}

async function createNode(
	plugin: ReactRNPlugin,
	parent: Rem,
	key: string,
	canWrite?: () => Promise<boolean>,
	text?: RichTextInterface
): Promise<Rem> {
	await requireWrite(canWrite);
	const rem = key === PORTAL_KEY ? await plugin.rem.createPortal() : await plugin.rem.createRem();
	if (!rem) throw new Error('RemNote could not create the Upcoming view.');
	if (text) {
		await requireWrite(canWrite);
		await rem.setText(text);
	}
	const marker = { id: rem._id, parentId: parent._id, key };
	await requireWrite(canWrite);
	await rem.setPowerupProperty(UPCOMING_POWERUP, UPCOMING_KEY_SLOT, [JSON.stringify(marker)]);
	if ((await nodeKey(rem, parent._id)) !== key)
		throw new Error('RemNote could not identify the Upcoming view.');
	const siblings = await parent.getChildrenRem();
	let position = siblings.length;
	if (key.startsWith(GROUP_PREFIX)) {
		for (const [index, sibling] of siblings.entries()) {
			const next = await nodeKey(sibling, parent._id);
			if (next?.startsWith(GROUP_PREFIX) && next > key) {
				position = index;
				break;
			}
		}
	}
	await requireWrite(canWrite);
	await rem.setParent(parent, position);
	if ((await rem.getParentRem())?._id !== parent._id) {
		throw new Error('RemNote could not place the Upcoming view in this document.');
	}
	return rem;
}

function groupTasks(tasks: Task[], today: string): Map<string, Group> {
	const daysRemaining = (Date.parse('9999-12-31') - Date.parse(today)) / 86_400_000;
	const until = shiftDay(today, Math.min(7, daysRemaining));
	const groups = new Map<string, Group>();
	for (const task of tasks) {
		const day = task.due ?? task.source.day;
		if (!day || !validDay(day) || day <= today || day > until) continue;
		const key = `${GROUP_PREFIX}${day}:${task.source.id}`;
		const group = groups.get(key) ?? { day, sourceId: task.source.id, tasks: new Map() };
		if (!group.tasks.has(task.id)) group.tasks.set(task.id, task);
		groups.set(key, group);
	}
	return groups;
}

async function destinationAncestors(destination: Rem): Promise<Set<string>> {
	const ids = new Set<string>();
	let current: Rem | undefined = destination;
	while (current) {
		if (ids.has(current._id)) {
			throw new Error('RemNote could not verify the destination’s parent outline.');
		}
		if (
			(await isPortal(current)) ||
			(await current.hasPowerup(UPCOMING_POWERUP)) ||
			(await current.hasPowerup(ROLLED_CODE))
		) {
			throw new Error('Choose a document outside a rollover view.');
		}
		if (
			(await current.hasPowerup('doNotRollover')) ||
			(await current.getTodoStatus()) === 'Finished'
		) {
			throw new Error('Choose a document outside excluded or completed branches.');
		}
		ids.add(current._id);
		if (!current.parent) break;
		const parent = await current.getParentRem();
		if (parent?._id !== current.parent) {
			throw new Error('RemNote could not read the destination’s parent outline.');
		}
		current = parent;
	}
	return ids;
}

async function protectedRem(rem: Rem): Promise<boolean> {
	return (
		(await isPortal(rem)) ||
		(await rem.hasPowerup('doNotRollover')) ||
		(await rem.hasPowerup(UPCOMING_POWERUP))
	);
}

async function protectedChildren(root: Rem, destinationId: string): Promise<boolean> {
	const pending = [root];
	const seen = new Set([root._id]);
	while (pending.length) {
		const rem = pending.pop()!;
		for (const child of await rem.getChildrenRem()) {
			if (isBacklinkView(child)) continue;
			if (
				child.parent !== rem._id ||
				seen.has(child._id) ||
				child._id === destinationId ||
				(await protectedRem(child)) ||
				(await child.hasPowerup(ROLLED_CODE)) ||
				(await child.hasPowerup('omniRollover')) ||
				(await child.hasPowerup(DAILY_CODE))
			)
				return true;
			seen.add(child._id);
			pending.push(child);
		}
	}
	return false;
}

async function matchesDailyDate(
	plugin: ReactRNPlugin,
	rem: Rem,
	task: Task,
	day: string
): Promise<boolean> {
	const isDailySource = task.source.kind === 'daily' && rem._id === task.source.id;
	if (!(await rem.hasPowerup(DAILY_CODE))) return !isDailySource;
	const actual = await readDailyDay(plugin, rem);
	return !!actual && actual <= day && (!isDailySource || actual === day);
}

async function refreshTask(
	plugin: ReactRNPlugin,
	task: Task,
	destinationId: string,
	day: string
): Promise<Rem | undefined> {
	const rem = await plugin.rem.findOne(task.id);
	if (
		!rem ||
		(rem.parent ?? undefined) !== task.parentId ||
		(await protectedRem(rem)) ||
		(await rem.hasPowerup(ROLLED_CODE)) ||
		!(await unfinished(rem)) ||
		!(await matchesDailyDate(plugin, rem, task, day))
	)
		return;

	const seen = new Set([rem._id]);
	const path: string[] = [];
	let foundSource = rem._id === task.source.id;
	let child = rem;
	while (child.parent) {
		const parent = await child.getParentRem();
		if (
			!parent ||
			child.parent !== parent._id ||
			seen.has(parent._id) ||
			(await protectedRem(parent)) ||
			(await parent.getTodoStatus()) === 'Finished' ||
			!(await matchesDailyDate(plugin, parent, task, day))
		)
			return;
		seen.add(parent._id);
		const ownership = (await parent.hasPowerup(ROLLED_CODE))
			? await readContainer(plugin, parent)
			: undefined;
		if (ownership?.role === 'portal') return;
		if (parent._id === task.source.id) foundSource = true;
		if (!foundSource && ownership?.role !== 'section' && ownership?.role !== 'source') {
			path.push(ownership?.originalId ?? parent._id);
		}
		child = parent;
	}
	if (
		!foundSource ||
		path.length !== task.path.length ||
		path.some((id, index) => id !== task.path[path.length - index - 1].id) ||
		(await protectedChildren(rem, destinationId))
	)
		return;
	return rem;
}

async function readOwnedNode(
	plugin: ReactRNPlugin,
	node: Rem,
	parentId: string,
	key: string
): Promise<Rem> {
	const current = await plugin.rem.findOne(node._id);
	if (
		!current ||
		current.parent !== parentId ||
		(await nodeKey(current, parentId)) !== key ||
		(await isPortal(current)) !== (key === PORTAL_KEY)
	) {
		throw new Error('The Upcoming view moved or changed. Refresh and try again.');
	}
	return current;
}

async function readDestination(plugin: ReactRNPlugin, destinationId: string): Promise<Rem> {
	const destination = await plugin.rem.findOne(destinationId);
	if (!destination || !(await destination.isDocument()) || (await isPortal(destination))) {
		throw new Error('Open a document to insert the Upcoming view.');
	}
	return destination;
}

async function addUpcoming(
	plugin: ReactRNPlugin,
	destinationId: string,
	tasks: Task[],
	today: string,
	canWrite?: () => Promise<boolean>
): Promise<number> {
	const groups = groupTasks(tasks, today);
	if (!groups.size) return 0;
	const destination = await readDestination(plugin, destinationId);
	const ancestors = await destinationAncestors(destination);
	const sections = (await ownedChildren(destination)).get(ROOT_KEY) ?? [];
	const existingGroups = new Map<string, ExistingGroup>();
	const groupPortalIds = new Map<string, Set<string>>();
	let section: Rem | undefined;

	for (const existingSection of sections) {
		if (await isPortal(existingSection)) continue;
		section ??= existingSection;
		for (const [key, rows] of await ownedChildren(existingSection)) {
			if (!key.startsWith(GROUP_PREFIX)) continue;
			for (const row of rows) {
				if (await isPortal(row)) continue;
				if (!existingGroups.has(key))
					existingGroups.set(key, { section: existingSection, row });
				for (const portal of (await ownedChildren(row)).get(PORTAL_KEY) ?? []) {
					if (!(await isPortal(portal))) continue;
					if (!existingGroups.get(key)?.portal)
						existingGroups.set(key, { section: existingSection, row, portal });
					const ids = groupPortalIds.get(key) ?? new Set<string>();
					ids.add(portal._id);
					groupPortalIds.set(key, ids);
				}
			}
		}
	}

	let added = 0;
	for (const key of [...groups.keys()].sort()) {
		const { day, sourceId, tasks: group } = groups.get(key)!;
		const portalIds = groupPortalIds.get(key) ?? new Set<string>();
		const alreadyLinked = async (rem: Rem) =>
			portalIds.size > 0 &&
			(await rem.portalsAndDocumentsIn()).some((location) => portalIds.has(location._id));
		let placement = existingGroups.get(key);
		for (const task of group.values()) {
			if (ancestors.has(task.id)) continue;
			if (!placement?.portal) {
				const eligible = await refreshTask(plugin, task, destinationId, day);
				if (!eligible || (await alreadyLinked(eligible))) continue;
				const currentDestination = await readDestination(plugin, destinationId);
				if ((await destinationAncestors(currentDestination)).has(task.id)) continue;
				section ??= await createNode(plugin, currentDestination, ROOT_KEY, canWrite, [
					'Upcoming',
				]);
				const root = await readOwnedNode(
					plugin,
					placement?.section ?? section,
					destinationId,
					ROOT_KEY
				);
				const row = placement
					? await readOwnedNode(plugin, placement.row, root._id, key)
					: await createNode(
							plugin,
							root,
							key,
							canWrite,
							await plugin.richText.text(`${day} · `).rem(sourceId).value()
						);
				const portal = await createNode(plugin, row, PORTAL_KEY, canWrite);
				placement = { section: root, row, portal };
				portalIds.add(portal._id);
			}
			const [portal] = await Promise.all([
				readOwnedNode(plugin, placement.portal!, placement.row._id, PORTAL_KEY),
				readOwnedNode(plugin, placement.row, placement.section._id, key),
				readOwnedNode(plugin, placement.section, destinationId, ROOT_KEY),
			]);
			const rem = await refreshTask(plugin, task, destinationId, day);
			if (!rem || (await alreadyLinked(rem))) continue;
			if (
				(await destinationAncestors(await readDestination(plugin, destinationId))).has(
					task.id
				)
			)
				continue;
			await requireWrite(canWrite);
			await rem.addToPortal(portal);
			if (!(await hasPersistentPortalLink(rem, portal._id))) {
				throw new Error('RemNote could not link a task in the Upcoming view.');
			}
			added++;
		}
	}
	return added;
}

export async function insertUpcoming(
	plugin: ReactRNPlugin,
	destinationId: string,
	tasks: Task[],
	now = new Date(),
	canWrite?: () => Promise<boolean>
): Promise<number> {
	const today = dayKey(now);
	const result = lastInsertion.then(() =>
		addUpcoming(plugin, destinationId, tasks, today, canWrite)
	);
	lastInsertion = result.catch(() => undefined);
	return await result;
}
