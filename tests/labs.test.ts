import assert from 'node:assert/strict';
import test from 'node:test';
import type { Applied, Plan, Preferences, Task } from '../src/domain';
import {
	dismissKept,
	insertUpcoming,
	loadLabs,
	recordKept,
	setReminder,
	UPCOMING_POWERUP,
} from '../src/labs';
import { registerPowerups } from '../src/remnote/host';
import { FakeHost, FakeRem } from './fakeHost';

const now = new Date(2026, 11, 20, 12);
const day = '2026-12-20';
const tomorrow = '2026-12-21';
const prefs: Preferences = {
	schedule: 'manual',
	time: '23:00',
	lookback: 7,
	includeDaily: true,
	portalMode: true,
	groupBySource: true,
	debug: false,
	labs: { reminders: true, keep: true, upcoming: true },
};
const disabled = { ...prefs, labs: { reminders: false, keep: false, upcoming: false } };

async function makeHost() {
	const host = new FakeHost(() => now);
	await registerPowerups(host.plugin);
	return host;
}

function task(rem: FakeRem, source: FakeRem, due?: string, path: FakeRem[] = []): Task {
	return {
		id: rem._id,
		title: 'Private task title',
		source: { kind: 'reminder', id: source._id, title: 'Private document title' },
		path: path.map((parent) => ({ id: parent._id, title: parent.text.join('') })),
		parentId: rem.parent ?? undefined,
		action: 'portal',
		due,
	};
}

function record(
	host: FakeHost,
	tasks: Task[],
	applied: Partial<Applied> = {},
	preferences = prefs
) {
	const plan: Plan = { day, tasks, destination: { kind: 'today', title: 'Today' }, skipped: [] };
	return recordKept(host.plugin, preferences, plan, {
		added: [],
		moved: [],
		skipped: [],
		errors: [],
		...applied,
	});
}

test('reminders are per-knowledge-base, validate dates, and survive disabling and cancellation', async () => {
	const host = await makeHost();
	const other = new FakeHost(() => now, 'other-kb');
	other.addRem('Different knowledge base');
	await registerPowerups(other.plugin);
	const source = host.addRem('Private document title');
	const first = host.addRem('Private task title', { parent: source, todo: 'Unfinished' });
	first.isTodo = async () => false;
	const second = host.addRem('Second task', { parent: source, todo: 'Unfinished' });
	const otherTask = other.addRem('Another task', { todo: 'Unfinished' });

	await assert.rejects(setReminder(host.plugin, first._id, '2026-02-30'), /valid reminder date/);
	await assert.rejects(setReminder(host.plugin, source._id, day), /unfinished task/);
	await Promise.all([
		setReminder(host.plugin, first._id, day),
		setReminder(host.plugin, second._id, tomorrow),
		setReminder(other.plugin, otherTask._id, day),
	]);

	assert.deepEqual((await loadLabs(host.plugin, disabled)).reminders, {});
	assert.deepEqual((await loadLabs(host.plugin, prefs)).reminders, {
		[first._id]: day,
		[second._id]: tomorrow,
	});
	assert.deepEqual((await loadLabs(other.plugin, prefs)).reminders, { [otherTask._id]: day });
	const storage = host.snapshot().synced;
	assert.equal(storage.length, 1);
	assert.notEqual(storage[0][0], other.snapshot().synced[0][0]);
	assert.doesNotMatch(JSON.stringify(storage), /Private|Second task/);

	await setReminder(host.plugin, first._id, null);
	assert.deepEqual((await loadLabs(host.plugin, prefs)).reminders, { [second._id]: tomorrow });
});

test('due reminders clear after confirmed placement and never clear on a failed or early run', async () => {
	const host = await makeHost();
	const source = host.addRem('Source');
	const due = host.addRem('Due task', { parent: source, todo: 'Unfinished' });
	const future = host.addRem('Future task', { parent: source, todo: 'Unfinished' });
	await setReminder(host.plugin, due._id, day);
	await setReminder(host.plugin, future._id, tomorrow);

	const selection = [task(due, source), task(future, source)];
	await record(host, selection, { errors: ['temporary failure'] });
	await record(host, selection, { added: [due._id] }, disabled);
	assert.deepEqual((await loadLabs(host.plugin, prefs)).reminders, {
		[due._id]: day,
		[future._id]: tomorrow,
	});

	await record(host, selection, {
		added: [future._id],
		skipped: [{ id: due._id, reason: 'already-present' }],
	});
	assert.deepEqual((await loadLabs(host.plugin, prefs)).reminders, { [future._id]: tomorrow });
});

test('Keep tracks selected placements, remembers dismissal, and only prunes observed completions', async () => {
	const host = await makeHost();
	const source = host.addRem('Source');
	const keep = host.addRem('Keep task', { parent: source, todo: 'Unfinished' });
	const drop = host.addRem('Drop task', { parent: source, todo: 'Unfinished' });
	const unavailable = host.addRem('Temporarily unavailable task', {
		parent: source,
		todo: 'Unfinished',
	});
	const unselected = host.addRem('Unselected task', { parent: source, todo: 'Unfinished' });
	const selected = [keep, drop, unavailable].map((rem) => task(rem, source));
	const added = [keep._id, drop._id, unavailable._id, unselected._id];
	await record(host, selected, { added });
	await dismissKept(host.plugin, drop._id);
	await record(host, selected, { added });
	assert.deepEqual((await loadLabs(host.plugin, prefs)).kept, [keep._id, unavailable._id]);
	assert.deepEqual((await loadLabs(host.plugin, prefs)).dismissed, [drop._id]);
	assert.deepEqual((await loadLabs(host.plugin, disabled)).kept, []);
	assert.deepEqual((await loadLabs(host.plugin, prefs)).kept, [keep._id, unavailable._id]);
	await keep.setTodoStatus('Finished');
	await drop.setTodoStatus('Finished');
	await setReminder(host.plugin, unavailable._id, tomorrow);
	const findMany = host.plugin.rem.findMany;
	host.plugin.rem.findMany = async (ids) =>
		(await findMany(ids))?.filter((rem) => rem._id !== unavailable._id);
	await record(host, []);
	assert.deepEqual(await loadLabs(host.plugin, prefs), {
		reminders: { [unavailable._id]: tomorrow },
		kept: [unavailable._id],
		dismissed: [],
	});
	host.plugin.rem.findMany = findMany;
	await unavailable.setTodoStatus('Finished');

	await record(host, []);
	assert.deepEqual(await loadLabs(host.plugin, prefs), {
		reminders: {},
		kept: [],
		dismissed: [],
	});
	assert.deepEqual(source.children, [keep._id, drop._id, unavailable._id, unselected._id]);
});

test('Upcoming links future tasks in chronological date and source groups without moving originals', async () => {
	const host = await makeHost();
	const destination = host.addRem('Dashboard', { document: true });
	const userSection = host.addRem('Upcoming', { parent: destination });
	const source = host.addRem('Project', { document: true });
	const later = host.addRem('Week-end task', { parent: source, todo: 'Unfinished' });
	const earlier = host.addRem('Tomorrow task', { parent: source, todo: 'Unfinished' });
	const finished = host.addRem('Completed task', { parent: source, todo: 'Finished' });
	const outside = host.addRem('Outside window', { parent: source, todo: 'Unfinished' });
	const originals = source.children;
	assert.equal(
		await insertUpcoming(
			host.plugin,
			destination._id,
			[task(later, source, '2026-12-27')],
			now
		),
		1
	);
	assert.equal(
		await insertUpcoming(
			host.plugin,
			destination._id,
			[
				task(later, source, '2026-12-27'),
				task(earlier, source, tomorrow),
				task(finished, source, tomorrow),
				task(outside, source, '2026-12-28'),
				task(earlier, source, tomorrow),
			],
			now
		),
		1
	);

	const [existing, section] = await destination.getChildrenRem();
	assert.equal(existing._id, userSection._id);
	assert.equal(await section.hasPowerup(UPCOMING_POWERUP), true);
	const groups = await section.getChildrenRem();
	assert.deepEqual(
		groups.map((group) => group.text),
		[
			[`${tomorrow} · `, { i: 'q', _id: source._id }],
			['2026-12-27 · ', { i: 'q', _id: source._id }],
		]
	);
	const [[earlyPortal], [latePortal]] = await Promise.all(
		groups.map((group) => group.getChildrenRem())
	);
	assert.deepEqual(earlyPortal.portalTargets, [earlier._id]);
	assert.deepEqual(latePortal.portalTargets, [later._id]);
	assert.deepEqual(source.children, originals);
	assert.equal(earlier.parent, source._id);
	await earlier.setTodoStatus('Finished');
	assert.equal(
		await (await earlyPortal.getPortalDirectlyIncludedRem())[0].getTodoStatus(),
		'Finished'
	);
	assert.equal(
		host.operations.some(({ method }) => method === 'moveRems' || method === 'remove'),
		false
	);
});

test('Upcoming can retry a partially inserted group and reuse an edited heading', async () => {
	const host = await makeHost();
	const destination = host.addRem('Dashboard', { document: true });
	const source = host.addRem('Project', { document: true });
	const first = host.addRem('First', { parent: source, todo: 'Unfinished' });
	const second = host.addRem('Second', { parent: source, todo: 'Unfinished' });
	const tasks = [task(first, source, tomorrow), task(second, source, tomorrow)];
	host.failNext('addToPortal', ({ id }) => id === second._id);
	await assert.rejects(
		insertUpcoming(host.plugin, destination._id, tasks, now),
		/Simulated host failure/
	);
	const [section] = await destination.getChildrenRem();
	await section.setText(['My plans']);
	const [group] = await section.getChildrenRem();
	const [portal] = await group.getChildrenRem();
	assert.deepEqual(portal.portalTargets, [first._id]);

	const counts = await Promise.all([
		insertUpcoming(host.plugin, destination._id, tasks, now),
		insertUpcoming(host.plugin, destination._id, tasks, now),
	]);
	assert.deepEqual(counts, [1, 0]);
	assert.deepEqual(portal.portalTargets, [first._id, second._id]);
	assert.deepEqual(destination.children, [section._id]);
	assert.deepEqual(section.text, ['My plans']);
	assert.deepEqual(section.children, [group._id]);
	assert.deepEqual(group.children, [portal._id]);
});

test('Upcoming does not create empty sections for moved tasks or recursive placements', async () => {
	const host = await makeHost();
	const source = host.addRem('Project', { document: true });
	const parent = host.addRem('Ancestor task', { parent: source, todo: 'Unfinished' });
	const destination = host.addRem('Dashboard', { parent, document: true });
	const moved = host.addRem('Moved task', { parent, todo: 'Unfinished' });
	const tasks = [task(parent, source, tomorrow), task(moved, source, tomorrow)];
	host.move(moved, source, 0);
	assert.equal(await insertUpcoming(host.plugin, destination._id, tasks, now), 0);
	assert.deepEqual(destination.children, []);
	await assert.rejects(insertUpcoming(host.plugin, parent._id, tasks, now), /Open a document/);
});

test('Upcoming rechecks changed ancestors and protected descendants before each link', async () => {
	const host = await makeHost();
	const destination = host.addRem('Dashboard', { document: true });
	const source = host.addRem('Project', { document: true });
	const first = host.addRem('First', { parent: source, todo: 'Unfinished' });
	const completes = host.addRem('Parent that gets completed', { parent: source });
	const excluded = host.addRem('Parent that gets excluded', { parent: source });
	const moved = host.addRem('Parent that moves within the project', { parent: source });
	const portalChild = host.addRem('Task that receives a portal', {
		parent: source,
		todo: 'Unfinished',
	});
	const nested = [completes, excluded, moved].map((parent) =>
		task(host.addRem('Nested task', { parent, todo: 'Unfinished' }), source, tomorrow, [parent])
	);
	const tasks = [task(first, source, tomorrow), ...nested, task(portalChild, source, tomorrow)];
	const link = first.addToPortal.bind(first);
	first.addToPortal = async (portal) => {
		await link(portal);
		await completes.setTodoStatus('Finished');
		await excluded.addPowerup('doNotRollover');
		const newParent = host.addRem('New context', { parent: source });
		host.move(moved, newParent, 0);
		const insertedPortal = host.addRem('', { parent: portalChild, portal: true });
		insertedPortal.getChildrenRem = async () => {
			throw new Error('Do not enter a portal while checking a task');
		};
	};

	assert.equal(await insertUpcoming(host.plugin, destination._id, tasks, now), 1);
	const portal = host.descendants(destination).find((rem) => rem.type === 6);
	assert.deepEqual(portal?.portalTargets, [first._id]);
});

test('Upcoming checks the write guard before creation and between links', async () => {
	const host = await makeHost();
	const destination = host.addRem('Dashboard', { document: true });
	const source = host.addRem('Project', { document: true });
	const first = host.addRem('First', { parent: source, todo: 'Unfinished' });
	const second = host.addRem('Second', { parent: source, todo: 'Unfinished' });
	const tasks = [task(first, source, tomorrow), task(second, source, tomorrow)];
	const before = host.snapshot();
	await assert.rejects(
		insertUpcoming(host.plugin, destination._id, tasks, now, async () => false),
		/Refresh and try again/
	);
	assert.deepEqual(host.snapshot(), before);

	const stillOwns = async () => !host.operations.some(({ method }) => method === 'addToPortal');
	await assert.rejects(
		insertUpcoming(host.plugin, destination._id, tasks, now, stillOwns),
		/Refresh and try again/
	);
	const portal = host.descendants(destination).find((rem) => rem.type === 6);
	assert.deepEqual(portal?.portalTargets, [first._id]);
	assert.equal(
		await insertUpcoming(host.plugin, destination._id, tasks, now, async () => true),
		1
	);
	assert.deepEqual(portal?.portalTargets, [first._id, second._id]);
});

test('Upcoming confirms persistent membership when a filtered portal reports a temporary link', async () => {
	const host = await makeHost();
	const destination = host.addRem('Dashboard', { document: true });
	const source = host.addRem('Project', { document: true });
	const first = host.addRem('First', { parent: source, todo: 'Unfinished' });
	const tasks = [task(first, source, tomorrow)];
	const addToPortal = first.addToPortal.bind(first);
	first.addToPortal = async (ref) => {
		host.requireRem(ref).getPortalDirectlyIncludedRem = async () => [first];
	};

	await assert.rejects(
		insertUpcoming(host.plugin, destination._id, tasks, now),
		/could not link/
	);
	const portal = host.descendants(destination).find((rem) => rem.type === 6);
	assert.deepEqual(portal?.portalTargets, []);
	first.addToPortal = addToPortal;
	assert.equal(await insertUpcoming(host.plugin, destination._id, tasks, now), 1);
	assert.deepEqual(portal?.portalTargets, [first._id]);
});

test('Upcoming preserves the original snapshot and links a rescheduled reminder once on its new date', async () => {
	const host = await makeHost();
	const destination = host.addRem('Dashboard', { document: true });
	const source = host.addRem('Project', { document: true });
	const reminder = host.addRem('Reminder to reschedule', { parent: source, todo: 'Unfinished' });
	const newDate = '2026-12-22';
	await setReminder(host.plugin, reminder._id, tomorrow);
	const original = task(
		reminder,
		source,
		(await loadLabs(host.plugin, prefs)).reminders[reminder._id]
	);
	assert.equal(await insertUpcoming(host.plugin, destination._id, [original], now), 1);
	const [section] = await destination.getChildrenRem();
	const [oldGroup] = await section.getChildrenRem();
	const [oldPortal] = await oldGroup.getChildrenRem();

	await setReminder(host.plugin, reminder._id, newDate);
	const revised = task(
		reminder,
		source,
		(await loadLabs(host.plugin, prefs)).reminders[reminder._id]
	);
	assert.equal(await insertUpcoming(host.plugin, destination._id, [revised, revised], now), 1);
	assert.equal(await insertUpcoming(host.plugin, destination._id, [revised], now), 0);
	const groupRows = await section.getChildrenRem();
	assert.equal(groupRows.length, 2);
	assert.equal(groupRows[0]._id, oldGroup._id);
	assert.deepEqual(groupRows[1].text, [`${newDate} · `, { i: 'q', _id: source._id }]);
	const [newPortal] = await groupRows[1].getChildrenRem();
	assert.deepEqual(oldPortal.portalTargets, [reminder._id]);
	assert.deepEqual(newPortal.portalTargets, [reminder._id]);
	await reminder.setTodoStatus('Finished');
	assert.equal(
		await (await oldPortal.getPortalDirectlyIncludedRem())[0].getTodoStatus(),
		'Finished'
	);
	assert.equal(
		await (await newPortal.getPortalDirectlyIncludedRem())[0].getTodoStatus(),
		'Finished'
	);
});

test('Upcoming protects destination ancestors, including changes between links', async () => {
	const host = await makeHost();
	const branch = host.addRem('Folder');
	const destination = host.addRem('Dashboard', { parent: branch, document: true });
	const source = host.addRem('Project', { document: true });
	const first = host.addRem('First', { parent: source, todo: 'Unfinished' });
	const second = host.addRem('Second', { parent: source, todo: 'Unfinished' });
	const tasks = [task(first, source, tomorrow), task(second, source, tomorrow)];
	await branch.addPowerup('doNotRollover');
	await assert.rejects(
		insertUpcoming(host.plugin, destination._id, tasks, now),
		/excluded or completed/
	);
	assert.deepEqual(destination.children, []);
	const liveBranch = host.addRem('Unprotected folder');
	host.move(destination, liveBranch, 0);
	const link = first.addToPortal.bind(first);
	first.addToPortal = async (ref) => {
		await link(ref);
		await liveBranch.setTodoStatus('Finished');
	};
	await assert.rejects(
		insertUpcoming(host.plugin, destination._id, tasks, now),
		/excluded or completed/
	);
	const portal = host.descendants(destination).find((rem) => rem.type === 6);
	assert.deepEqual(portal?.portalTargets, [first._id]);
});

test('Upcoming rejects a changed daily source date or a future-dated ancestor', async () => {
	const host = await makeHost();
	const destination = host.addRem('Dashboard', { document: true });
	const outer = host.addDailyDoc(day);
	const source = host.addDailyDoc(tomorrow);
	host.move(source, outer, 0);
	const rem = host.addRem('Daily task', { parent: source, todo: 'Unfinished' });
	const planned = task(rem, source, tomorrow);
	planned.source = { ...planned.source, kind: 'daily', day: tomorrow };

	await source.setPowerupProperty('d', 'Date', [day]);
	assert.equal(await insertUpcoming(host.plugin, destination._id, [planned], now), 0);
	await source.setPowerupProperty('d', 'Date', [tomorrow]);
	await outer.setPowerupProperty('d', 'Date', ['2026-12-22']);
	assert.equal(await insertUpcoming(host.plugin, destination._id, [planned], now), 0);
	assert.deepEqual(destination.children, []);
	await outer.setPowerupProperty('d', 'Date', [day]);
	assert.equal(await insertUpcoming(host.plugin, destination._id, [planned], now), 1);
});

test('Upcoming traverses valid source and destination outlines deeper than 128 ancestors', async () => {
	const host = await makeHost();
	const source = host.addRem('Project', { document: true });
	let parent = source;
	let branch = host.addRem('Destination folder');
	const path = [];
	for (let index = 0; index < 130; index++) {
		parent = host.addRem(`Source outline ${index}`, { parent });
		path.push(parent);
		branch = host.addRem(`Destination outline ${index}`, { parent: branch });
	}
	const rem = host.addRem('Task in deep outline', { parent, todo: 'Unfinished' });
	const destination = host.addRem('Dashboard', { parent: branch, document: true });
	assert.equal(
		await insertUpcoming(
			host.plugin,
			destination._id,
			[task(rem, source, tomorrow, path)],
			now
		),
		1
	);
});
