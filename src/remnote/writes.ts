import type { PluginRem as Rem, ReactRNPlugin } from '@remnote/plugin-sdk';
import type { Applied, Plan, Preferences, RunProgress, SkipReason, Skipped, Task } from '../domain';
import { readDailyDay } from './daily';
import { DAILY_CODE, isBacklinkView, isPortal, remTitle, scopedKey } from './host';
import {
	containerText,
	markContainer,
	matchesRoute,
	readContainer,
	ROLLED_CODE,
	type ContainerRoute,
} from './ownership';

interface CreatedContainer {
	id: string;
	revision?: number;
	route: ContainerRoute;
}

interface WriteContext {
	plugin: ReactRNPlugin;
	destinationId: string;
	seen: Set<string>;
	linkedPortals: Set<string>;
	created: CreatedContainer[];
	containers: Map<string, string>;
}

interface CurrentTask {
	rem: Rem;
	children: Set<string>;
}

const EXCLUDED = 'doNotRollover';
const OMNI = 'omniRollover';
const UPCOMING = 'rolloverUpcomingV2';
const LOOKUP_BATCH = 12;
const CLEANUP_LIMIT = 1_024;
const CLEANUP_KEY = 'emptyMoveWrapperRevisions';

function skip(task: Task, reason: SkipReason): Skipped {
	return { id: task.id, title: task.title, reason };
}

async function destinationContents(
	destination: Rem
): Promise<{ ids: Set<string>; portals: Set<string> }> {
	const rems = await destination.getDescendants();
	const ids = new Set(rems.map((rem) => rem._id));
	const portals = new Set<string>();
	// The Upcoming snapshot is a separate view. A task appearing there still
	// needs to reach the action list on its scheduled day.
	for (let index = 0; index < rems.length; index += LOOKUP_BATCH) {
		await Promise.all(
			rems.slice(index, index + LOOKUP_BATCH).map(async (rem) => {
				if ((await isPortal(rem)) && !(await rem.hasPowerup(UPCOMING)))
					portals.add(rem._id);
			})
		);
	}
	return { ids, portals };
}

function alreadyPresent(task: Task, seen: Set<string>): boolean {
	return (
		seen.has(task.id) ||
		seen.has(task.source.id) ||
		task.path.some((parent) => seen.has(parent.id))
	);
}

export async function hasPersistentPortalLink(original: Rem, portalId: string): Promise<boolean> {
	// Direct portal rows reflect temporary search filters. The original's graph locations do not.
	return (await original.portalsAndDocumentsIn()).some((location) => location._id === portalId);
}

function existingPortalLinks(plugin: ReactRNPlugin, portalIds: Set<string>) {
	const cache = new Map<string, Promise<boolean>>();
	return async (task: Task, original?: Rem): Promise<boolean> => {
		if (!portalIds.size) return false;
		for (const id of new Set([
			task.id,
			...task.path.map((parent) => parent.id),
			task.source.id,
		])) {
			let hasLink = cache.get(id);
			if (!hasLink) {
				hasLink = (async () => {
					const rem = original?._id === id ? original : await plugin.rem.findOne(id);
					return (
						(await rem?.portalsAndDocumentsIn())?.some((location) =>
							portalIds.has(location._id)
						) ?? false
					);
				})();
				cache.set(id, hasLink);
			}
			if (await hasLink) return true;
		}
		return false;
	};
}

export async function removeExisting(
	plugin: ReactRNPlugin,
	plan: Plan,
	_prefs: Preferences
): Promise<Plan> {
	if (plan.blocked || !plan.destination.id || !plan.tasks.length) return plan;
	const destination = await plugin.rem.findOne(plan.destination.id);
	if (!destination) return { ...plan, blocked: 'The rollover destination is unavailable.' };

	const existing = await destinationContents(destination);
	const hasPortalLink = existingPortalLinks(plugin, existing.portals);
	const tasks: Task[] = [];
	const skipped = [...plan.skipped];
	for (let index = 0; index < plan.tasks.length; index += LOOKUP_BATCH) {
		const batch = plan.tasks.slice(index, index + LOOKUP_BATCH);
		const present = await Promise.all(
			batch.map(
				async (task) => alreadyPresent(task, existing.ids) || (await hasPortalLink(task))
			)
		);
		for (const [offset, task] of batch.entries()) {
			if (present[offset]) skipped.push(skip(task, 'already-present'));
			else tasks.push(task);
		}
	}
	return { ...plan, tasks, skipped };
}

async function stillInSource(plugin: ReactRNPlugin, node: Rem, task: Task, day: string) {
	const source = node._id === task.source.id;
	// An Omni branch is always linked, even if its Daily Doc uses Move.
	if (task.action === 'move' && (await node.hasPowerup(OMNI))) return false;
	if (source && task.source.kind === 'omni' && !(await node.hasPowerup(OMNI))) return false;
	const daily = await node.hasPowerup(DAILY_CODE);
	if (!daily) return !source || task.source.kind !== 'daily';
	if (task.action === 'move' && (node._id === task.id || !source)) return false;
	const actual = await readDailyDay(plugin, node);
	if (!actual || actual > day) return false;
	if (source && task.source.kind === 'daily') {
		return actual < day && actual === task.source.day;
	}
	return true;
}

async function currentTask(
	plugin: ReactRNPlugin,
	task: Task,
	prefs: Preferences,
	day: string,
	destinationId: string | undefined,
	protectedIds: Set<string>
): Promise<CurrentTask | SkipReason> {
	if (task.due && task.due > day) return 'deferred';
	if (
		task.action === 'move' &&
		(prefs.portalMode || !prefs.includeDaily || task.source.kind !== 'daily')
	) {
		return 'changed';
	}
	const rem = await plugin.rem.findOne(task.id);
	if (!rem) return 'unavailable';
	if (
		rem._id === destinationId ||
		(await isPortal(rem)) ||
		(await rem.hasPowerup(ROLLED_CODE)) ||
		(await rem.hasPowerup(UPCOMING))
	) {
		return 'protected';
	}

	const status = await rem.getTodoStatus();
	if (status === 'Finished') return 'completed';
	if (status !== 'Unfinished' || (rem.parent ?? undefined) !== task.parentId) return 'changed';
	if ((await remTitle(plugin, rem)) !== task.title) return 'changed';
	if (await rem.hasPowerup(EXCLUDED)) return 'excluded';
	if (!(await stillInSource(plugin, rem, task, day))) return 'changed';

	let foundSource = task.id === task.source.id;
	const ancestorIds = new Set([task.id]);
	const path: string[] = [];
	let parentId = rem.parent;
	while (parentId) {
		if (ancestorIds.has(parentId)) return 'changed';
		if (parentId === destinationId) return 'already-present';
		ancestorIds.add(parentId);
		const parent = await plugin.rem.findOne(parentId);
		if (!parent) return 'unavailable';
		if (await parent.hasPowerup(EXCLUDED)) return 'excluded';
		if ((await parent.getTodoStatus()) === 'Finished') return 'completed';
		if ((await isPortal(parent)) || (await parent.hasPowerup(UPCOMING))) return 'protected';
		if (!(await stillInSource(plugin, parent, task, day))) return 'changed';

		if (parent._id === task.source.id) foundSource = true;
		if (!foundSource && task.source.kind === 'daily') {
			const ownership = (await parent.hasPowerup(ROLLED_CODE))
				? await readContainer(plugin, parent)
				: undefined;
			if (ownership?.role !== 'section' && ownership?.role !== 'source') {
				path.push(ownership?.originalId ?? parent._id);
			}
		}
		parentId = parent.parent;
	}

	if (!foundSource) return 'changed';
	if (
		task.source.kind === 'daily' &&
		(path.length !== task.path.length ||
			path.some((id, index) => id !== task.path[path.length - index - 1].id))
	)
		return 'changed';

	const [children, descendants] = await Promise.all([rem.getChildrenRem(), rem.getDescendants()]);
	const descendantIds = new Set(descendants.map((child) => child._id));
	if (children.some((child) => !descendantIds.has(child._id))) return 'unavailable';
	if ([rem, ...descendants].some((node) => node.children?.some((id) => !descendantIds.has(id))))
		return 'unavailable';
	for (const child of descendants) {
		if (
			child._id === destinationId ||
			protectedIds.has(child._id) ||
			((await isPortal(child)) && !isBacklinkView(child)) ||
			(await child.hasPowerup(EXCLUDED)) ||
			(await child.hasPowerup(OMNI)) ||
			(await child.hasPowerup(ROLLED_CODE)) ||
			(await child.hasPowerup(UPCOMING)) ||
			(await child.hasPowerup(DAILY_CODE))
		)
			return 'protected';
	}
	return { rem, children: new Set(children.map((child) => child._id)) };
}

async function findContainer(
	plugin: ReactRNPlugin,
	rem: Rem,
	route: ContainerRoute
): Promise<boolean> {
	if (rem.parent !== route.parentId || (await isPortal(rem)) !== (route.role === 'portal'))
		return false;
	if (!(await rem.hasPowerup(ROLLED_CODE))) return false;
	const ownership = await readContainer(plugin, rem);
	return !!ownership && matchesRoute(rem, ownership, route);
}

async function findOwnedSibling(
	plugin: ReactRNPlugin,
	children: Rem[],
	route: ContainerRoute
): Promise<Rem | undefined> {
	// Choose the same visible sibling when two clients attached this route at once.
	children.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a._id.localeCompare(b._id));
	for (const child of children) {
		if (await findContainer(plugin, child, route)) return child;
	}
}

async function discardUnattached(plugin: ReactRNPlugin, created: Rem): Promise<void> {
	if (!Number.isFinite(created.updatedAt)) return;
	try {
		const fresh = await plugin.rem.findOne(created._id);
		if (
			fresh?.updatedAt === created.updatedAt &&
			fresh.parent === created.parent &&
			(await fresh.hasPowerup(ROLLED_CODE))
		) {
			await removeIfUnchangedAndEmpty(plugin, fresh);
		}
	} catch {
		// A failed cleanup must not hide the original write failure.
	}
}

async function ensureContainer(context: WriteContext, route: ContainerRoute): Promise<string> {
	const { plugin, created, containers } = context;
	const key = JSON.stringify(route);
	const cachedId = containers.get(key);
	if (cachedId) {
		const cached = await plugin.rem.findOne(cachedId);
		if (cached && (await findContainer(plugin, cached, route))) return cachedId;
		throw new Error('The rollover section changed during this run.');
	}

	const parent = await plugin.rem.findOne(route.parentId);
	if (!parent || (await isPortal(parent)) || (await parent.hasPowerup(EXCLUDED))) {
		throw new Error('The rollover destination changed during this run.');
	}
	const children = await parent.getChildrenRem();
	const sibling = await findOwnedSibling(plugin, children, route);
	if (sibling) {
		containers.set(key, sibling._id);
		return sibling._id;
	}

	const rem =
		route.role === 'portal' ? await plugin.rem.createPortal() : await plugin.rem.createRem();
	if (!rem) throw new Error('RemNote could not create a rollover container.');
	await rem.addPowerup(ROLLED_CODE);
	const tagged = await plugin.rem.findOne(rem._id);
	if (!tagged) throw new Error('RemNote could not read the new rollover container.');
	try {
		await markContainer(tagged, route);
	} catch {
		// Confirm ownership below in case only the response was interrupted.
	}
	// Some hosts report an unavailable slot or a rejected attachment without throwing.
	const marked = await plugin.rem.findOne(rem._id);
	if (
		!marked ||
		!(await marked.hasPowerup(ROLLED_CODE)) ||
		!(await readContainer(plugin, marked))
	) {
		await discardUnattached(plugin, tagged);
		throw new Error('RemNote could not mark the new rollover container.');
	}

	const text = containerText(route);
	let staged = marked;
	if (text.length) {
		try {
			await marked.setText(text);
		} catch {
			await discardUnattached(plugin, marked);
			throw new Error('RemNote could not label the new rollover container.');
		}
		staged = (await plugin.rem.findOne(rem._id)) ?? marked;
	}
	try {
		await staged.setParent(parent._id, children.length);
	} catch {
		// Confirm whether the write reached RemNote before attempting another attachment.
	}
	const attached = await plugin.rem.findOne(rem._id);
	if (!attached || !(await findContainer(plugin, attached, route))) {
		await discardUnattached(plugin, staged);
		throw new Error('RemNote could not attach the new rollover container.');
	}

	const revision = Number.isFinite(attached.updatedAt) ? attached.updatedAt : undefined;
	created.push({ id: attached._id, revision, route });
	const canonical = await findOwnedSibling(plugin, await parent.getChildrenRem(), route);
	const id = canonical?._id ?? attached._id;
	containers.set(key, id);
	return id;
}

async function taskContainer(
	context: WriteContext,
	task: Task,
	prefs: Preferences
): Promise<string> {
	const { destinationId } = context;
	let parentId = await ensureContainer(context, {
		role: 'section',
		destinationId,
		parentId: destinationId,
	});
	// A standalone tagged task is already its own live link.
	const sourceId = prefs.groupBySource && task.source.id !== task.id ? task.source.id : undefined;
	if (sourceId) {
		parentId = await ensureContainer(context, {
			role: 'source',
			destinationId,
			parentId,
			sourceId,
			originalId: sourceId,
		});
	}

	if (task.action === 'portal') {
		return ensureContainer(context, { role: 'portal', destinationId, parentId, sourceId });
	}
	for (const group of task.path) {
		parentId = await ensureContainer(context, {
			role: 'move-wrapper',
			destinationId,
			parentId,
			sourceId,
			originalId: group.id,
		});
	}
	return parentId;
}

async function destinationIsAllowed(plugin: ReactRNPlugin, destination: Rem) {
	const visited = new Set<string>();
	let current: Rem | undefined = destination;
	while (current && !visited.has(current._id)) {
		visited.add(current._id);
		const [excluded, rolled, upcoming, status] = await Promise.all([
			current.hasPowerup(EXCLUDED),
			current.hasPowerup(ROLLED_CODE),
			current.hasPowerup(UPCOMING),
			current.getTodoStatus(),
		]);
		if (excluded || rolled || upcoming || status === 'Finished' || (await isPortal(current)))
			return false;
		if (!current.parent) return true;
		current = await plugin.rem.findOne(current.parent);
	}
	return false;
}

async function parentInDestination(
	plugin: ReactRNPlugin,
	parentId: string,
	destinationId: string
): Promise<Rem | undefined> {
	const parent = await plugin.rem.findOne(parentId);
	let rem = parent;
	const visited = new Set<string>();
	while (rem && !visited.has(rem._id)) {
		if (rem._id === destinationId)
			return (await destinationIsAllowed(plugin, rem)) ? parent : undefined;
		if ((await rem.hasPowerup(EXCLUDED)) || (await rem.getTodoStatus()) === 'Finished') return;
		visited.add(rem._id);
		const ownership = await readContainer(plugin, rem);
		if (
			!ownership ||
			ownership.destinationId !== destinationId ||
			ownership.parentId !== rem.parent
		)
			return;
		rem = await plugin.rem.findOne(rem.parent);
	}
}

async function attachTask(
	plugin: ReactRNPlugin,
	task: Task,
	current: CurrentTask,
	parent: Rem
): Promise<'changed' | undefined> {
	const original = current.rem;
	if (task.action === 'portal') {
		try {
			await original.addToPortal(parent._id);
		} catch {
			// Verify separately because an interrupted response can follow a committed write.
		}
		if (!(await hasPersistentPortalLink(original, parent._id)))
			throw new Error('RemNote could not add a live task portal entry.');
	} else {
		const children = await parent.getChildrenRem();
		const currentChildren = await original.getChildrenRem();
		if (
			currentChildren.length !== current.children.size ||
			currentChildren.some((child) => !current.children.has(child._id))
		) {
			return 'changed';
		}
		try {
			await original.setParent(parent._id, children.length);
		} catch {
			// Confirm the original still exists at the requested destination.
		}
		if ((await plugin.rem.findOne(original._id))?.parent !== parent._id) {
			throw new Error('RemNote could not move an original task.');
		}
	}
}

export async function applyPlan(
	plugin: ReactRNPlugin,
	plan: Plan,
	prefs: Preferences,
	canWrite?: () => Promise<boolean>,
	onProgress?: (progress: RunProgress) => void
): Promise<Applied> {
	const result: Applied = {
		added: [],
		moved: [],
		skipped: [...plan.skipped],
		destinationId: plan.destination.id,
		errors: [],
	};
	if (plan.blocked) {
		result.errors.push(plan.blocked);
		return result;
	}
	if (!plan.tasks.length) return result;

	async function checkWrite(): Promise<boolean> {
		try {
			if (!canWrite || (await canWrite())) return true;
		} catch {
			result.errors.push('Rollover could not verify write access.');
			return false;
		}
		result.errors.push(
			'Rollover paused. The day may have changed or another session may be running it.'
		);
		return false;
	}

	const protectedIds = new Set(
		plan.skipped.flatMap((item) =>
			item.id &&
			(item.reason === 'excluded' ||
				item.reason === 'deferred' ||
				item.reason === 'protected')
				? [item.id]
				: []
		)
	);
	let tasks = plan.tasks;
	let destination = plan.destination.id
		? await plugin.rem.findOne(plan.destination.id)
		: undefined;
	if (!destination && !plan.destination.id && plan.destination.kind === 'today') {
		let firstEligible = -1;
		for (const [index, task] of plan.tasks.entries()) {
			try {
				const check = await currentTask(
					plugin,
					task,
					prefs,
					plan.day,
					undefined,
					protectedIds
				);
				if (typeof check === 'string') {
					result.skipped.push(skip(task, check));
				} else {
					firstEligible = index;
					break;
				}
			} catch {
				result.errors.push('RemNote could not verify a source task.');
			}
		}
		if (firstEligible < 0) return result;
		tasks = tasks.slice(firstEligible);
		if (!(await checkWrite())) return result;
		destination = await plugin.date.getTodaysDoc();
	}
	if (
		!destination ||
		(await isPortal(destination)) ||
		(plan.destination.kind === 'fixed' && !(await destination.isDocument()))
	) {
		result.errors.push('The rollover destination is unavailable.');
		return result;
	}
	if (plan.destination.kind === 'today') {
		if (
			!(await destination.hasPowerup(DAILY_CODE)) ||
			(await readDailyDay(plugin, destination)) !== plan.day
		) {
			result.errors.push('The rollover day changed. Run rollover again for Today.');
			return result;
		}
	}
	if (!(await destinationIsAllowed(plugin, destination))) {
		result.errors.push('The rollover destination moved into a protected branch.');
		return result;
	}
	result.destinationId = destination._id;
	const existing = await destinationContents(destination);
	const hasPortalLink = existingPortalLinks(plugin, existing.portals);
	const context: WriteContext = {
		plugin,
		destinationId: destination._id,
		seen: existing.ids,
		linkedPortals: new Set(),
		containers: new Map(),
		created: [],
	};

	for (const [index, task] of tasks.entries()) {
		onProgress?.({
			current: plan.tasks.length - tasks.length + index + 1,
			total: plan.tasks.length,
		});
		try {
			if (alreadyPresent(task, context.seen)) {
				result.skipped.push(skip(task, 'already-present'));
				continue;
			}
			let current = await currentTask(
				plugin,
				task,
				prefs,
				plan.day,
				destination._id,
				protectedIds
			);
			if (typeof current === 'string') {
				result.skipped.push(skip(task, current));
				continue;
			}
			if (await hasPortalLink(task, current.rem)) {
				result.skipped.push(skip(task, 'already-present'));
				continue;
			}

			const countBefore = context.created.length;
			if (!(await checkWrite())) return result;
			const parentId = await taskContainer(context, task, prefs);
			const parent = await parentInDestination(plugin, parentId, destination._id);
			if (!parent) throw new Error('The rollover section changed during this run.');
			if (context.created.length !== countBefore) {
				current = await currentTask(
					plugin,
					task,
					prefs,
					plan.day,
					destination._id,
					protectedIds
				);
				if (typeof current === 'string') {
					result.skipped.push(skip(task, current));
					continue;
				}
			}
			if (
				task.action === 'portal' &&
				(await hasPersistentPortalLink(current.rem, parent._id))
			) {
				context.seen.add(task.id);
				context.linkedPortals.add(parent._id);
				result.skipped.push(skip(task, 'already-present'));
				continue;
			}

			if (!(await checkWrite())) return result;
			const changed = await attachTask(plugin, task, current, parent);
			if (changed) {
				result.skipped.push(skip(task, changed));
				continue;
			}
			context.seen.add(task.id);
			if (task.action === 'portal') context.linkedPortals.add(parent._id);
			(task.action === 'portal' ? result.added : result.moved).push(task.id);
		} catch {
			result.errors.push(
				task.action === 'portal'
					? 'A task could not be added to a live portal.'
					: 'An original task could not be moved.'
			);
		}
	}

	if (context.created.length && (await checkWrite())) await tidyCreatedContainers(context);
	return result;
}

async function removeUneditedEmpty(
	plugin: ReactRNPlugin,
	rem: Rem,
	revision: number,
	route: ContainerRoute
): Promise<boolean> {
	if (rem.updatedAt !== revision || !(await findContainer(plugin, rem, route))) return false;
	return removeIfUnchangedAndEmpty(plugin, rem);
}

async function removeIfUnchangedAndEmpty(plugin: ReactRNPlugin, rem: Rem): Promise<boolean> {
	if (rem.children?.length || rem.backText?.length || (await rem.getChildrenRem()).length)
		return false;
	const portal = await isPortal(rem);
	if (portal && (await rem.getPortalDirectlyIncludedRem()).length) return false;
	if ((await rem.remsReferencingThis()).length || (await rem.taggedRem()).length) return false;
	for (const location of await rem.portalsAndDocumentsIn()) {
		if (await isPortal(location)) return false;
	}

	const fresh = await plugin.rem.findOne(rem._id);
	if (
		!fresh ||
		fresh.updatedAt !== rem.updatedAt ||
		fresh.parent !== rem.parent ||
		(await fresh.getChildrenRem()).length
	) {
		return false;
	}
	if (portal && (await fresh.getPortalDirectlyIncludedRem()).length) return false;
	await fresh.remove();
	return !(await plugin.rem.findOne(fresh._id));
}

async function tidyCreatedContainers({
	plugin,
	created,
	linkedPortals,
}: WriteContext): Promise<void> {
	if (!created.length) return;
	const moveRevisions: Array<[string, number]> = [];
	for (const { id, revision, route } of [...created].reverse()) {
		// Temporary portal filters can make a successfully populated portal
		// appear empty even if its revision was not updated by the host yet.
		if (revision === undefined || linkedPortals.has(id)) continue;
		try {
			const rem = await plugin.rem.findOne(id);
			if (
				rem &&
				!(await removeUneditedEmpty(plugin, rem, revision, route)) &&
				route.role === 'move-wrapper'
			) {
				moveRevisions.push([id, revision]);
			}
		} catch {
			// Leave the object intact when RemNote cannot confirm that removal is safe.
		}
	}
	if (!moveRevisions.length) return;
	try {
		const key = await scopedKey(plugin, CLEANUP_KEY);
		const previous = await plugin.storage.getLocal<Array<[string, number]>>(key);
		await plugin.storage.setLocal(
			key,
			[...(previous ?? []), ...moveRevisions].slice(-CLEANUP_LIMIT)
		);
	} catch {
		// Without revision evidence a later cleanup will leave these containers intact.
	}
}

export async function cleanup(plugin: ReactRNPlugin): Promise<number> {
	const key = await scopedKey(plugin, CLEANUP_KEY);
	const revisions = (await plugin.storage.getLocal<Array<[string, number]>>(key)) ?? [];
	const remaining: Array<[string, number]> = [];
	let removed = 0;
	for (const [id, revision] of revisions) {
		const rem = await plugin.rem.findOne(id);
		if (!rem || rem.updatedAt !== revision || !(await rem.hasPowerup(ROLLED_CODE))) continue;
		const ownership = await readContainer(plugin, rem);
		if (ownership?.role !== 'move-wrapper') continue;
		if (await removeUneditedEmpty(plugin, rem, revision, ownership)) removed++;
		else remaining.push([id, revision]);
	}
	await plugin.storage.setLocal(key, remaining);
	return removed;
}
