import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LabState, Preferences } from '../src/domain';
import { discover } from '../src/remnote/discover';
import { registerPowerups } from '../src/remnote/host';
import { CONTAINER_SLOT } from '../src/remnote/ownership';
import { FakeHost, type FakeRem } from './fakeHost';

const day = '2026-03-09';
const preferences: Preferences = {
	schedule: 'first-use',
	time: '23:00',
	lookback: 7,
	includeDaily: true,
	portalMode: true,
	groupBySource: true,
	debug: false,
	labs: { reminders: false, upcoming: false, keep: false },
};
const noLabs: LabState = { reminders: {}, kept: [], dismissed: [] };

function open(host: FakeHost, title: string, parent?: FakeRem, tags?: string[]) {
	return host.addRem(title, { parent, tags, todo: 'Unfinished' });
}

test('discovers individual and nested Omni tasks without a Daily Document powerup', async () => {
	const host = new FakeHost();
	const project = host.addRem('Biology', { document: true, tags: ['omniRollover'] });
	const list = host.addRem('Lab work', { parent: project });
	const first = open(host, 'Read notes', list);
	const second = open(host, 'Draft questions', project);
	const individual = open(host, 'Water plants', undefined, ['omniRollover']);
	const before = host.snapshot();

	const { plan } = await discover(
		host.plugin,
		{ ...preferences, portalMode: false },
		day,
		noLabs
	);
	assert.deepEqual(host.snapshot(), before);
	assert.deepEqual(host.operations, []);
	assert.deepEqual(plan.destination, { kind: 'today', title: 'Today', id: undefined });
	assert.deepEqual(
		plan.tasks.map((task) => [task.id, task.source.id, task.action]),
		[
			[first._id, project._id, 'portal'],
			[second._id, project._id, 'portal'],
			[individual._id, individual._id, 'portal'],
		]
	);
	assert.deepEqual(plan.tasks[0].path, [{ id: list._id, title: 'Lab work' }]);
});

test('uses existing date slots, inclusive local lookback, actual parent order, and Omni priority', async () => {
	const host = new FakeHost();
	const today = host.addDailyDoc(day, 'Existing today');
	const yesterday = host.addDailyDoc('2026-03-08', 'Yesterday');
	const boundary = host.addDailyDoc('2026-03-02', 'Oldest allowed');
	const older = host.addDailyDoc('2026-03-01');
	const future = host.addDailyDoc('2026-03-10');
	delete boundary.state.properties.d.Date; // Existing notes can have only the timestamp slot.
	future.state.properties.d.Timestamp = yesterday.state.properties.d.Timestamp;
	const first = open(host, 'First', yesterday);
	const extra = host.addRem('Nested list', { parent: yesterday });
	const second = open(host, 'Second', extra);
	const overlap = open(host, 'Overlapping', yesterday, ['omniRollover']);
	const oldest = open(host, 'At limit', boundary);
	open(host, 'Today', today);
	open(host, 'Too old', older);
	const later = open(host, 'Future tagged task', future, ['omniRollover']);

	const { plan } = await discover(
		host.plugin,
		{ ...preferences, portalMode: false },
		day,
		noLabs
	);
	assert.equal(plan.destination.id, today._id);
	assert.equal(plan.destination.title, 'Existing today');
	assert.deepEqual(
		plan.tasks.map((task) => [task.id, task.source.id, task.action]),
		[
			[first._id, yesterday._id, 'move'],
			[second._id, yesterday._id, 'move'],
			[oldest._id, boundary._id, 'move'],
			[overlap._id, overlap._id, 'portal'],
		]
	);
	assert.equal(plan.tasks[1].parentId, extra._id);
	assert.deepEqual(plan.tasks[1].path, [{ id: extra._id, title: 'Nested list' }]);
	assert.ok(plan.skipped.some((skip) => skip.id === overlap._id && skip.reason === 'duplicate'));
	assert.ok(
		plan.skipped.some((skip) => skip.id === later._id && skip.reason === 'outside-window')
	);
	assert.ok(!plan.skipped.some((skip) => skip.id === older._id || skip.id === future._id));
	assert.deepEqual(host.operations, []);
});

test('reads live children in order and recognizes an unfinished Todo before its status slot syncs', async () => {
	const host = new FakeHost();
	const yesterday = host.addDailyDoc('2026-03-08');
	const parent = host.addRem('Outline', { parent: yesterday });
	const first = open(host, 'First task', parent);
	const second = open(host, 'Second task', parent);
	const statusSyncPending = host.addRem('Status slot still syncing', { parent, tags: ['o'] });
	statusSyncPending.getTodoStatus = async () => 'Unfinished';
	assert.equal(await statusSyncPending.isTodo(), false);
	const liveReads: string[] = [];
	for (const rem of [yesterday, parent]) {
		Object.defineProperty(rem, 'children', { value: [] });
		rem.getChildrenRem = async () => {
			liveReads.push(rem._id);
			return host.findMany(rem.state.children);
		};
	}

	const { plan } = await discover(host.plugin, preferences, day, noLabs);
	assert.deepEqual(
		plan.tasks.map((task) => task.id),
		[first._id, second._id, statusSyncPending._id]
	);
	assert.deepEqual(liveReads, [yesterday._id, parent._id]);
});

test('caches canonical Daily Doc dates after a cold read and refreshes edited notes and KB changes', async () => {
	const host = new FakeHost();
	host.plugin.kb.getCurrentKnowledgeBaseData = async () =>
		assert.fail('Read restricted knowledge base metadata');
	const today = host.addDailyDoc(day);
	const previous = host.addDailyDoc('2026-03-08');
	const task = open(host, 'Yesterday task', previous);
	const reads: Array<[string, string]> = [];
	let previousRevision = 1;
	Object.defineProperty(today, 'updatedAt', { value: 1 });
	Object.defineProperty(previous, 'updatedAt', { get: () => previousRevision });
	for (const rem of [today, previous]) {
		const read = rem.getPowerupProperty.bind(rem);
		rem.getPowerupProperty = async (code, slot) => {
			reads.push([rem._id, slot]);
			return read(code, slot);
		};
	}

	const first = (await discover(host.plugin, preferences, day, noLabs)).plan;
	assert.deepEqual(
		first.tasks.map((item) => item.id),
		[task._id]
	);
	assert.deepEqual(reads.splice(0), [
		[today._id, 'Date'],
		[previous._id, 'Date'],
	]);
	assert.deepEqual((await discover(host.plugin, preferences, day, noLabs)).plan, first);
	assert.deepEqual(reads, []);

	previous.state.properties.d.Date = ['2026-03-10'];
	previousRevision += 1;
	assert.deepEqual((await discover(host.plugin, preferences, day, noLabs)).plan.tasks, []);
	assert.deepEqual(reads.splice(0), [[previous._id, 'Date']]);

	const firstPowerup = host.getPowerup('d');
	assert.ok(firstPowerup);
	const otherPowerup = host.addRem('Other Daily Documents');
	otherPowerup.taggedRem = firstPowerup.taggedRem.bind(firstPowerup);
	const getPowerup = host.plugin.powerup.getPowerupByCode;
	host.plugin.powerup.getPowerupByCode = (code) =>
		code === 'd' ? host.plugin.rem.findOne(otherPowerup._id) : getPowerup(code);
	await discover(host.plugin, preferences, day, noLabs);
	assert.deepEqual(reads, [
		[today._id, 'Date'],
		[previous._id, 'Date'],
	]);
	assert.deepEqual(host.operations, []);
});

test('falls back to raw rich date and timestamp slots when their plain values are unavailable', async () => {
	const host = new FakeHost();
	const today = host.addDailyDoc(day);
	const previous = host.addDailyDoc('2026-03-08');
	const task = open(host, 'Previous task', previous);
	const displayDate = host.addRem(day);
	today.state.properties.d.Date = [{ i: 'q', _id: displayDate._id }];
	delete previous.state.properties.d.Date;
	for (const rem of [today, previous]) rem.getPowerupProperty = async () => '';

	const { plan } = await discover(host.plugin, preferences, day, noLabs);
	assert.equal(plan.destination.id, today._id);
	assert.deepEqual(
		plan.tasks.map((item) => item.id),
		[task._id]
	);
});

test('only reads associated dates for Omni sources in project-only mode with a fixed destination', async () => {
	const host = new FakeHost();
	const destination = host.addRem('Agenda', { document: true });
	const unrelated = host.addDailyDoc('2026-03-07');
	const future = host.addDailyDoc('2026-03-10');
	const blocked = open(host, 'Future Omni task', future, ['omniRollover']);
	const eligible = open(host, 'Ordinary Omni task', undefined, ['omniRollover']);
	unrelated.getPowerupProperty = async () => assert.fail('Read unrelated Daily Doc slots');
	const options = { ...preferences, includeDaily: false, destinationId: destination._id };

	const { plan } = await discover(host.plugin, options, day, noLabs);
	assert.deepEqual(
		plan.tasks.map((item) => item.id),
		[eligible._id]
	);
	assert.ok(
		plan.skipped.some((item) => item.id === blocked._id && item.reason === 'outside-window')
	);
});

test('checks deep blockers, excludes stale portal links, and protects a parent containing a nested Omni task', async () => {
	const host = new FakeHost();
	const yesterday = host.addDailyDoc('2026-03-08');
	const finished = host.addRem('Closed branch', { parent: yesterday, todo: 'Finished' });
	const excluded = host.addRem('Protected branch', {
		parent: yesterday,
		tags: ['doNotRollover'],
	});
	const nested = host.addRem('Nested level', { parent: excluded });
	const finishedChild = open(host, 'Under completed', finished, ['omniRollover']);
	const excludedChild = open(host, 'Under excluded', nested, ['omniRollover']);
	const protectedParent = open(host, 'Open parent', yesterday);
	const nestedOmni = open(host, 'Independently tagged', protectedParent, ['omniRollover']);
	open(host, 'Protected child', protectedParent, ['doNotRollover']);
	const unprotectedChild = open(host, 'Other child', protectedParent);
	const stableParent = open(host, 'Normal parent', yesterday);
	open(host, 'Nested open', stableParent);
	host.addRem('Nested complete', { parent: stableParent, todo: 'Finished' });
	const external = open(host, 'Only in the portal');
	const portal = host.addRem('Historical portal', {
		parent: yesterday,
		portal: true,
		tags: ['rolled'],
	});
	portal.state.portalTargets.push(external._id);
	portal.state.children.push(external._id);
	yesterday.state.children.push(external._id, yesterday._id, unprotectedChild._id);

	for (const portalMode of [false, true]) {
		const { plan } = await discover(host.plugin, { ...preferences, portalMode }, day, noLabs);
		assert.deepEqual(
			plan.tasks.map((task) => task.id),
			[unprotectedChild._id, stableParent._id, nestedOmni._id]
		);
		assert.equal(plan.tasks[2].action, 'portal');
		assert.ok(
			plan.skipped.some(
				(skip) => skip.id === finishedChild._id && skip.reason === 'completed'
			)
		);
		assert.ok(
			plan.skipped.some((skip) => skip.id === excludedChild._id && skip.reason === 'excluded')
		);
		assert.ok(
			plan.skipped.some(
				(skip) => skip.id === protectedParent._id && skip.reason === 'protected'
			)
		);
	}
});

test('blocks destination loops and verifies fixed destinations independently of source selection', async () => {
	const host = new FakeHost();
	const project = open(host, 'Ancestor', undefined, ['omniRollover']);
	const destination = host.addRem('Agenda', { parent: project, document: true });
	const inDestination = open(host, 'Existing task', destination, ['omniRollover']);
	const sibling = open(host, 'Sibling task', project);
	const cycle = open(host, 'Cyclic task', undefined, ['omniRollover']);
	cycle.state.children.push(cycle._id);
	cycle.state.parent = cycle._id;
	const options = { ...preferences, includeDaily: false, destinationId: destination._id };

	const { plan } = await discover(host.plugin, options, day, noLabs);
	assert.deepEqual(plan.destination, { id: destination._id, title: 'Agenda', kind: 'fixed' });
	assert.deepEqual(
		plan.tasks.map((task) => task.id),
		[sibling._id]
	);
	assert.ok(
		plan.skipped.some((skip) => skip.id === inDestination._id && skip.reason === 'protected')
	);
	assert.ok(plan.skipped.some((skip) => skip.id === cycle._id && skip.reason === 'unavailable'));

	const missing = await discover(
		host.plugin,
		{ ...options, destinationId: 'missing' },
		day,
		noLabs
	);
	assert.match(missing.plan.blocked ?? '', /destination is unavailable/);
	assert.equal(missing.plan.destination.kind, 'fixed');
	assert.deepEqual(host.operations, []);
});

test('carries original moved tasks inside current and legacy wrappers without rolling the wrappers', async () => {
	const host = new FakeHost();
	await registerPowerups(host.plugin);
	const yesterday = host.addDailyDoc('2026-03-08');
	const section = open(host, 'Rolled over', yesterday, ['rolled']);
	const group = open(host, 'Previous source', section, ['rolled']);
	const wrapper = open(host, 'Project Outline', group, ['rolled']);
	for (const [rem, role, originalId] of [
		[section, 'section'],
		[group, 'source'],
		[wrapper, 'move-wrapper', 'original-outline'],
	] as const) {
		await rem.setPowerupProperty('rolled', CONTAINER_SLOT, [
			JSON.stringify({
				version: 2,
				id: rem._id,
				role,
				destinationId: yesterday._id,
				parentId: rem.parent,
				originalId,
			}),
		]);
	}
	const modernTask = open(host, 'Current moved task', wrapper);
	const legacy = open(host, 'Legacy wrapper', yesterday, ['rolled']);
	const legacyTask = open(host, 'Legacy moved task', legacy);
	const upcoming = host.addRem('Upcoming', { parent: yesterday, tags: ['rolloverUpcomingV2'] });
	open(host, 'Anything in the Upcoming branch', upcoming, ['omniRollover']);

	const { plan } = await discover(
		host.plugin,
		{ ...preferences, portalMode: false },
		day,
		noLabs
	);
	assert.deepEqual(
		plan.tasks.map((task) => task.id),
		[modernTask._id, legacyTask._id]
	);
	assert.equal(plan.tasks[0].parentId, wrapper._id);
	assert.deepEqual(plan.tasks[0].path, [{ id: 'original-outline', title: 'Project Outline' }]);
	assert.deepEqual(plan.tasks[1].path, [{ id: legacy._id, title: 'Legacy wrapper' }]);
});

test('honors Labs timing and suppression independently of ordinary Daily and Omni sources', async () => {
	const host = new FakeHost();
	const folder = host.addRem('School');
	const project = host.addRem('Project', { parent: folder, document: true });
	const active = host.addDailyDoc('2026-03-08');
	const future = host.addDailyDoc('2026-03-16');
	const old = host.addDailyDoc('2026-02-28');
	const beyond = host.addDailyDoc('2026-03-17');
	const due = open(host, 'Due reminder', project);
	const deferred = open(host, 'Deferred Omni task', active, ['omniRollover']);
	const kept = open(host, 'Kept past lookback', old);
	const dismissed = open(host, 'Dismissed outside lookback', old);
	const ordinary = open(host, 'Dismissed but ordinarily eligible', active);
	const soon = open(host, 'Future Daily task', future);
	const stillFuture = open(host, 'Reminder within future Daily Doc', future);
	const tooLate = open(host, 'After horizon', beyond);
	const labs: LabState = {
		reminders: {
			[due._id]: '2026-03-09',
			[deferred._id]: '2026-03-10',
			[stillFuture._id]: '2026-03-11',
			[tooLate._id]: '2026-03-17',
		},
		kept: [kept._id, dismissed._id, ordinary._id],
		dismissed: [dismissed._id, ordinary._id],
	};
	const options = { ...preferences, labs: { reminders: true, upcoming: true, keep: true } };

	const result = await discover(host.plugin, options, day, labs, true);
	assert.deepEqual(
		result.plan.tasks.map((task) => [task.id, task.source.kind]),
		[
			[ordinary._id, 'daily'],
			[due._id, 'reminder'],
			[kept._id, 'kept'],
		]
	);
	assert.equal(result.plan.tasks[1].source.id, project._id);
	assert.ok(
		result.plan.skipped.some((skip) => skip.id === deferred._id && skip.reason === 'deferred')
	);
	assert.deepEqual(
		result.upcoming.map((task) => [task.id, task.due]),
		[
			[deferred._id, '2026-03-10'],
			[soon._id, '2026-03-16'],
			[stillFuture._id, '2026-03-16'],
		]
	);
	const disabled = await discover(host.plugin, preferences, day, labs, true);
	assert.deepEqual(
		disabled.plan.tasks.map((task) => task.id),
		[ordinary._id, deferred._id]
	);
	assert.deepEqual(disabled.upcoming, []);
	const withoutUpcoming = await discover(host.plugin, options, day, labs);
	assert.deepEqual(withoutUpcoming.plan, result.plan);
	assert.deepEqual(host.operations, []);
});
