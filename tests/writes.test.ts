import assert from 'node:assert/strict';
import test from 'node:test';
import type { Plan, Preferences, Task } from '../src/domain';
import { registerPowerups } from '../src/remnote/host';
import { applyPlan, cleanup, removeExisting } from '../src/remnote/writes';
import { FakeHost, type FakeRem } from './fakeHost';

const today = '2026-12-20';
const preferences: Preferences = {
	schedule: 'manual',
	time: '23:00',
	lookback: 7,
	includeDaily: true,
	portalMode: true,
	groupBySource: true,
	debug: false,
	labs: { reminders: false, upcoming: false, keep: false },
};

async function fixture() {
	const host = new FakeHost(() => new Date(`${today}T12:00:00`));
	await registerPowerups(host.plugin);
	return host;
}

function plannedTask(
	rem: FakeRem,
	source: FakeRem,
	action: Task['action'] = 'portal',
	path: Task['path'] = []
): Task {
	return {
		id: rem._id,
		title: String(rem.text[0]),
		parentId: rem.parent ?? undefined,
		source: {
			id: source._id,
			title: String(source.text[0]),
			kind: action === 'move' ? 'daily' : 'omni',
			day: action === 'move' ? String(source.state.properties.d.Date[0]) : undefined,
		},
		action,
		path,
	};
}

function plan(tasks: Task[], destination?: FakeRem): Plan {
	return {
		day: today,
		destination: { kind: 'today', id: destination?._id, title: 'Today' },
		tasks,
		skipped: [],
	};
}

function labels(host: FakeHost, parent: FakeRem): string[] {
	return host.findMany(parent.children).map((rem) => host.plainText(rem.text));
}

test('preview treats legacy portal entries as present and leaves their contents untouched', async () => {
	const host = await fixture();
	const project = host.addRem('Biology', { tags: ['omniRollover'] });
	const task = host.addRem('Read the paper', { parent: project, todo: 'Unfinished' });
	const destination = host.addDailyDoc(today);
	const legacy = host.addRem('', { parent: destination, portal: true, tags: ['rolled'] });
	await task.addToPortal(legacy);
	// The legacy link remains in the graph when a temporary portal filter hides it.
	legacy.getPortalDirectlyIncludedRem = async () => [];
	const original = host.snapshot();
	const result = await removeExisting(
		host.plugin,
		plan([plannedTask(task, project)], destination),
		preferences
	);

	assert.deepEqual(result.tasks, []);
	assert.equal(result.skipped[0].reason, 'already-present');
	assert.deepEqual(host.snapshot(), original);
});

test('a temporary portal filter cannot confirm or deduplicate a link that never persisted', async () => {
	const host = await fixture();
	const task = host.addRem('Check a sample', { todo: 'Unfinished', tags: ['omniRollover'] });
	const destination = host.addDailyDoc(today);
	const preview = plan([plannedTask(task, task)], destination);
	const addToPortal = task.addToPortal.bind(task);
	task.addToPortal = async (portal) => {
		host.requireRem(portal).getPortalDirectlyIncludedRem = async () => [task];
	};

	const failed = await applyPlan(host.plugin, preview, preferences);
	assert.deepEqual(failed.added, []);
	assert.equal(failed.errors.length, 1);
	assert.deepEqual(
		(await removeExisting(host.plugin, preview, preferences)).tasks,
		preview.tasks
	);

	task.addToPortal = addToPortal;
	const retry = await applyPlan(host.plugin, preview, preferences);
	assert.deepEqual(retry.added, [task._id]);
	assert.deepEqual(labels(host, destination), ['Rolled over']);
});

test('retry after a partial portal failure reuses the same source portal and never moves an original', async () => {
	const host = await fixture();
	const project = host.addRem('Biology', { tags: ['omniRollover'] });
	const first = host.addRem('Read the paper', { parent: project, todo: 'Unfinished' });
	const second = host.addRem('Check the results', { parent: project, todo: 'Unfinished' });
	const tasks = [plannedTask(first, project), plannedTask(second, project)];
	const destination = host.addDailyDoc(today);
	host.failNext('addToPortal', ({ id }) => id === second._id);

	const initial = await applyPlan(host.plugin, plan(tasks, destination), preferences);
	assert.deepEqual(initial.added, [first._id]);
	assert.equal(initial.errors.length, 1);
	const retry = await applyPlan(host.plugin, plan(tasks, destination), preferences);
	assert.deepEqual(retry.added, [second._id]);
	assert.equal(retry.skipped[0].reason, 'already-present');
	assert.deepEqual(retry.errors, []);
	assert.deepEqual(labels(host, destination), ['Rolled over']);
	const section = host.requireRem(destination.children[0]);
	assert.deepEqual(labels(host, section), ['Biology']);
	const group = host.requireRem(section.children[0]);
	assert.deepEqual(host.requireRem(group.children[0]).portalTargets, [first._id, second._id]);
	assert.deepEqual(project.children, [first._id, second._id]);
	assert.ok(
		!host.operations.some(
			({ method, id }) => method === 'setParent' && project.children.includes(id ?? '')
		)
	);
});

test('an unfinished task that becomes complete before applying does not cause a Daily Doc to be created', async () => {
	const host = await fixture();
	const task = host.addRem('Sort the references', { todo: 'Unfinished', tags: ['omniRollover'] });
	const preview = plan([plannedTask(task, task)]);
	await task.setTodoStatus('Finished');

	const result = await applyPlan(host.plugin, preview, preferences);
	assert.equal(result.skipped[0].reason, 'completed');
	assert.deepEqual(result.added, []);
	assert.ok(!host.operations.some(({ method }) => method === 'getTodaysDoc'));
});

test('a full portal write failure removes its empty provisional section', async () => {
	const host = await fixture();
	const project = host.addRem('Research', { tags: ['omniRollover'] });
	const task = host.addRem('Review an article', { parent: project, todo: 'Unfinished' });
	const destination = host.addDailyDoc(today);
	const legacy = host.addRem('Old rollover wrapper', { parent: destination, tags: ['rolled'] });
	host.failNext('addToPortal');

	const result = await applyPlan(
		host.plugin,
		plan([plannedTask(task, project)], destination),
		preferences
	);
	assert.deepEqual(result.added, []);
	assert.equal(result.errors.length, 1);
	assert.deepEqual(destination.children, [legacy._id]);
	assert.deepEqual(project.children, [task._id]);
});

test('an unavailable ownership slot leaves the destination and the source intact', async () => {
	const host = await fixture();
	const task = host.addRem('Review an article', { todo: 'Unfinished', tags: ['omniRollover'] });
	const destination = host.addDailyDoc(today);
	const preview = plan([plannedTask(task, task)], destination);
	const before = host.snapshot();
	host.failNext('setPowerupProperty');

	const failed = await applyPlan(host.plugin, preview, preferences);
	assert.equal(failed.errors.length, 1);
	assert.deepEqual(host.snapshot(), before);
	const retry = await applyPlan(host.plugin, preview, preferences);
	assert.deepEqual(retry.added, [task._id]);
	assert.deepEqual(labels(host, destination), ['Rolled over']);
});

test('a revoked write guard prevents an original from being added even after its container was created', async () => {
	const host = await fixture();
	const task = host.addRem('Review an article', { todo: 'Unfinished', tags: ['omniRollover'] });
	const destination = host.addDailyDoc(today);
	const preview = plan([plannedTask(task, task)], destination);
	const available = async () => !host.operations.some(({ method }) => method === 'createPortal');

	const failed = await applyPlan(host.plugin, preview, preferences, available);
	assert.equal(failed.errors.length, 1);
	assert.deepEqual(failed.added, []);
	assert.ok(!host.operations.some(({ method }) => method === 'addToPortal'));

	const retry = await applyPlan(host.plugin, preview, preferences);
	assert.deepEqual(retry.added, [task._id]);
	assert.deepEqual(labels(host, destination), ['Rolled over']);
});

test('Move preserves original hierarchy and cleanup removes only unedited owned empty path wrappers', async () => {
	const host = await fixture();
	const source = host.addDailyDoc('2026-12-19', 'Yesterday');
	const firstGroup = host.addRem('Chemistry', { parent: source });
	const first = host.addRem('Prepare samples', { parent: firstGroup, todo: 'Unfinished' });
	const secondGroup = host.addRem('Biology', { parent: source });
	const second = host.addRem('Book the microscope', { parent: secondGroup, todo: 'Unfinished' });
	const detail = host.addRem('Confirm with the lab', { parent: second, todo: 'Finished' });
	const destination = host.addDailyDoc(today);
	const legacy = host.addRem('Old rollover wrapper', { parent: destination, tags: ['rolled'] });
	const tasks = [
		plannedTask(first, source, 'move', [{ id: firstGroup._id, title: 'Chemistry' }]),
		plannedTask(second, source, 'move', [{ id: secondGroup._id, title: 'Biology' }]),
	];
	const prefs = { ...preferences, portalMode: false, groupBySource: false };

	const result = await applyPlan(host.plugin, plan(tasks, destination), prefs);
	assert.deepEqual(result.moved, [first._id, second._id]);
	assert.deepEqual(result.errors, []);
	assert.equal(detail.parent, second._id);
	assert.deepEqual(source.children, [firstGroup._id, secondGroup._id]);
	const firstWrapper = host.requireRem(first.parent!);
	const secondWrapper = host.requireRem(second.parent!);
	assert.equal(host.plainText(firstWrapper.text), 'Chemistry');
	assert.equal(host.plainText(secondWrapper.text), 'Biology');

	await secondWrapper.setText(['Changed']);
	await secondWrapper.setText([{ i: 'q', _id: secondGroup._id }]);
	await first.setParent(firstGroup);
	await second.setParent(secondGroup);
	assert.equal(await cleanup(host.plugin), 1);
	assert.equal(host.getRem(firstWrapper._id), undefined);
	assert.ok(host.getRem(secondWrapper._id));
	assert.ok(host.getRem(legacy._id));
	assert.ok(host.getRem(first._id));
	assert.ok(host.getRem(second._id));
});

test('Move reads actual descendants even when the SDK child snapshot is empty', async () => {
	const host = await fixture();
	const source = host.addDailyDoc('2026-12-19', 'Yesterday');
	const task = host.addRem('Prepare samples', { parent: source, todo: 'Unfinished' });
	const dest = host.addDailyDoc(today);
	const preview = plan([plannedTask(task, source, 'move')], dest);
	const protectedChild = host.addRem('Excluded notes', { parent: task, tags: ['doNotRollover'] });
	Object.defineProperty(task, 'children', { get: () => [] });
	task.getChildrenRem = async () => [protectedChild];
	task.getDescendants = async () => [protectedChild];

	const result = await applyPlan(host.plugin, preview, { ...preferences, portalMode: false });
	assert.deepEqual(result.moved, []);
	assert.equal(result.skipped[0].reason, 'protected');
	assert.equal(task.parent, source._id);
	assert.equal(protectedChild.parent, task._id);
	assert.deepEqual(dest.children, []);
});

test('Move stops when a direct child arrives after validation and before changing the parent', async () => {
	const host = await fixture();
	const source = host.addDailyDoc('2026-12-19', 'Yesterday');
	const task = host.addRem('Prepare samples', { parent: source, todo: 'Unfinished' });
	const destination = host.addDailyDoc(today);
	const preview = plan([plannedTask(task, source, 'move')], destination);
	const getChildren = task.getChildrenRem.bind(task);
	let lookups = 0;
	task.getChildrenRem = async () => {
		if (++lookups === 3) host.addRem('New details', { parent: task });
		return getChildren();
	};

	const result = await applyPlan(host.plugin, preview, { ...preferences, portalMode: false });
	assert.deepEqual(result.moved, []);
	assert.equal(result.skipped[0].reason, 'changed');
	assert.equal(task.parent, source._id);
	assert.deepEqual(labels(host, task), ['New details']);
});

test('a redated source, a removed Daily Doc tag or a new Omni tag cancels Move before creating Today', async () => {
	for (const edit of ['redate', 'remove tag', 'Omni on task', 'Omni on outline']) {
		const host = await fixture();
		const source = host.addDailyDoc('2026-12-19', 'Yesterday');
		const task = host.addRem('Prepare samples', { parent: source, todo: 'Unfinished' });
		const preview = plan([plannedTask(task, source, 'move')]);
		if (edit === 'redate') await source.setPowerupProperty('d', 'Date', ['2026-12-21']);
		if (edit === 'remove tag') await source.removePowerup('d');
		if (edit === 'Omni on task') await task.addPowerup('omniRollover');
		if (edit === 'Omni on outline') await source.addPowerup('omniRollover');
		const result = await applyPlan(host.plugin, preview, { ...preferences, portalMode: false });
		assert.equal(result.skipped[0]?.reason, 'changed', edit);
		assert.deepEqual(result.moved, [], edit);
		assert.equal(task.parent, source._id);
		assert.equal(host.getDailyDoc(today), undefined);
	}
});

test('an Omni task cannot be linked from a newly future Daily Doc', async () => {
	const host = await fixture();
	const yesterday = host.addDailyDoc('2026-12-19');
	const project = host.addRem('Survey', { parent: yesterday, tags: ['omniRollover'] });
	const task = host.addRem('Book tickets', { parent: project, todo: 'Unfinished' });
	const preview = plan([plannedTask(task, project)]);
	await yesterday.setPowerupProperty('d', 'Date', ['2026-12-23']);
	const result = await applyPlan(host.plugin, preview, preferences);
	assert.equal(result.skipped[0]?.reason, 'changed');
	assert.deepEqual(result.added, []);
	assert.equal(host.getDailyDoc(today), undefined);
});

test('a fixed document that moves under an exclusion cannot receive new tasks', async () => {
	const host = await fixture();
	const protectedBranch = host.addRem('Excluded', { tags: ['doNotRollover'] });
	const destination = host.addRem('Weekly plan', { document: true });
	const task = host.addRem('Schedule interviews', { todo: 'Unfinished', tags: ['omniRollover'] });
	const preview = plan([plannedTask(task, task)], destination);
	preview.destination.kind = 'fixed';
	await destination.setParent(protectedBranch);
	const result = await applyPlan(host.plugin, preview, {
		...preferences,
		destinationId: destination._id,
	});
	assert.deepEqual(result.added, []);
	assert.match(result.errors[0], /protected branch/);
	assert.deepEqual(destination.children, []);
});

test('cleanup never removes a confirmed portal even when filtering and a stale revision conceal its contents', async () => {
	const host = await fixture();
	const destination = host.addDailyDoc(today);
	const task = host.addRem('Visit', { todo: 'Unfinished', tags: ['omniRollover'] });
	const link = task.addToPortal.bind(task);
	task.addToPortal = async (portal) => {
		const view = host.requireRem(portal);
		const revision = view.updatedAt;
		await link(portal);
		view.state.updatedAt = revision;
		view.getPortalDirectlyIncludedRem = async () => [];
	};
	const result = await applyPlan(
		host.plugin,
		plan([plannedTask(task, task)], destination),
		preferences
	);
	assert.deepEqual(result.added, [task._id]);
	assert.deepEqual(
		host.descendants(destination).flatMap((rem) => rem.portalTargets),
		[task._id]
	);
	assert.equal(
		host.operations.some((op) => op.method === 'remove'),
		false
	);
});

test('Move refuses a task that becomes a dated document after the scan', async () => {
	const host = await fixture();
	const source = host.addDailyDoc('2026-12-19');
	const item = host.addRem('Dated outline', { parent: source, todo: 'Unfinished' });
	const preview = plan([plannedTask(item, source, 'move')]);
	await item.addPowerup('d');
	await item.setPowerupProperty('d', 'Date', ['2026-12-18']);
	const result = await applyPlan(host.plugin, preview, { ...preferences, portalMode: false });
	assert.equal(result.skipped[0]?.reason, 'changed');
	assert.deepEqual(result.moved, []);
	assert.equal(item.parent, source._id);
	assert.equal(host.getDailyDoc(today), undefined);
});
