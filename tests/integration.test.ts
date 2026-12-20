import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine } from '../src/engine';
import { dismissKept, insertUpcoming, setReminder } from '../src/labs';
import { registerPowerups, scopedKey } from '../src/remnote/host';
import { DESTINATION_KEY, registerSettings } from '../src/remnote/settings';
import { FakeHost, type FakeRem } from './fakeHost';

async function fixture(day = '2026-12-20') {
	let clock = new Date(`${day}T09:30:00`);
	const now = () => new Date(clock);
	const host = new FakeHost(now);
	await registerSettings(host.plugin);
	await registerPowerups(host.plugin);
	const newEngine = () => createEngine(host.plugin, now);
	return {
		host,
		engine: newEngine(),
		newEngine,
		advance(day: string, time = '09:30:00') {
			clock = new Date(`${day}T${time}`);
		},
	};
}

function currentDoc(host: FakeHost, day: string): FakeRem {
	const doc = host.getDailyDoc(day);
	assert.ok(doc, `Daily Doc for ${day} should exist`);
	return doc;
}

function namedChildren(host: FakeHost, parent: FakeRem, name: string): FakeRem[] {
	return host.findMany(parent.children).filter((rem) => host.plainText(rem.text) === name);
}

function targets(host: FakeHost, doc: FakeRem): string[] {
	return host.descendants(doc).flatMap((rem) => rem.portalTargets);
}

test('a fresh Omni project previews without writes and follows the original checkboxes across days', async () => {
	const { host, engine, advance, newEngine } = await fixture();
	const project = host.addRem('Biology', { document: true, tags: ['omniRollover'] });
	const prepare = host.addRem('Prepare notes', { parent: project, todo: 'Unfinished' });
	const lab = host.addRem('Lab', { parent: project });
	const record = host.addRem('Record observations', { parent: lab, todo: 'Unfinished' });
	const initialOrder = project.children;

	assert.equal(host.getPowerup('d'), undefined);
	const before = host.snapshot();
	const review = await engine.preview();
	assert.deepEqual(host.snapshot(), before);
	assert.ok(!host.operations.some(({ method }) => /^(getDailyDoc|getTodaysDoc)$/.test(method)));
	assert.equal(review.plan.destination.id, undefined);
	assert.deepEqual(
		review.plan.tasks.map(({ id }) => id),
		[prepare._id, record._id]
	);
	assert.deepEqual(review.plan.tasks[1].path, [{ id: lab._id, title: 'Lab' }]);
	assert.ok(review.plan.tasks.every(({ action }) => action === 'portal'));

	assert.equal((await engine.run('manual', review.plan))?.outcome, 'success');
	const today = currentDoc(host, '2026-12-20');
	assert.equal(namedChildren(host, today, 'Rolled over').length, 1);
	assert.deepEqual(targets(host, today), [prepare._id, record._id]);
	assert.equal((await engine.run('manual'))?.outcome, 'empty');
	assert.equal(namedChildren(host, today, 'Rolled over').length, 1);
	assert.deepEqual(targets(host, today), [prepare._id, record._id]);

	const showingPrepare = host
		.descendants(today)
		.find((rem) => rem.portalTargets.includes(prepare._id));
	assert.ok(showingPrepare);
	const originalCheckbox = (await showingPrepare.getPortalDirectlyIncludedRem()).find(
		(rem) => rem._id === prepare._id
	);
	assert.ok(originalCheckbox);
	await originalCheckbox.setTodoStatus('Finished');
	assert.equal(await prepare.getTodoStatus(), 'Finished');

	advance('2026-12-22');
	const restarted = newEngine();
	assert.equal((await restarted.run('auto'))?.outcome, 'success');
	assert.equal(await restarted.run('auto'), undefined);
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-22')), [record._id]);
	assert.deepEqual(targets(host, today), [prepare._id, record._id]);
	assert.deepEqual(project.children, initialOrder);
	assert.deepEqual(lab.children, [record._id]);
	assert.equal(host.getDailyDoc('2026-12-21'), undefined);
	assert.ok(
		!host.operations.some(
			({ method, id }) =>
				['moveRems', 'setParent'].includes(method) &&
				[prepare._id, record._id].includes(id ?? '')
		)
	);
});

test('Move preserves the daily task and its nesting while Omni stays live and protected branches stay put', async () => {
	const { host, engine, advance } = await fixture();
	host.setSetting('portal-mode', false);
	host.setSetting('group-portals', true);
	const yesterday = host.addDailyDoc('2026-12-19', 'Yesterday');
	const context = host.addRem('Coursework', { parent: yesterday });
	const checklist = host.addRem('Assignments', { parent: context });
	const assignment = host.addRem('Submit homework', { parent: checklist, todo: 'Unfinished' });
	const detail = host.addRem('Attach worksheet', { parent: assignment });
	const finishedDetail = host.addRem('Download worksheet', {
		parent: assignment,
		todo: 'Finished',
	});
	const avoid = host.addRem('Private', { parent: context, tags: ['doNotRollover'] });
	const deep = host.addRem('Nested', { parent: avoid });
	const excluded = host.addRem('Sensitive task', {
		parent: deep,
		todo: 'Unfinished',
		tags: ['omniRollover'],
	});
	const done = host.addRem('Completed list', { parent: yesterday, todo: 'Finished' });
	const doneChild = host.addRem('Keep with completed list', { parent: done, todo: 'Unfinished' });
	const project = host.addRem('Email Pat', { todo: 'Unfinished', tags: ['omniRollover'] });
	const future = host.addDailyDoc('2026-12-21');
	const futureChild = host.addRem('Start tomorrow', {
		parent: future,
		todo: 'Unfinished',
		tags: ['omniRollover'],
	});

	const { plan } = await engine.preview();
	assert.deepEqual(
		plan.tasks.map(({ id, action }) => [id, action]),
		[
			[assignment._id, 'move'],
			[project._id, 'portal'],
		]
	);
	assert.deepEqual(
		plan.tasks[0].path.map(({ id }) => id),
		[context._id, checklist._id]
	);
	assert.ok(plan.skipped.some(({ id, reason }) => id === excluded._id && reason === 'excluded'));
	assert.ok(plan.skipped.some(({ id, reason }) => id === done._id && reason === 'completed'));
	assert.ok(
		plan.skipped.some(({ id, reason }) => id === futureChild._id && reason === 'outside-window')
	);
	const result = await engine.run('manual');
	assert.equal(result?.outcome, 'success');
	assert.equal(result?.moved, 1);
	const today = currentDoc(host, '2026-12-20');
	assert.deepEqual(targets(host, today), [project._id]);
	const actual = await assignment.getParentRem();
	assert.ok(actual);
	assert.equal(host.plainText(actual.text), 'Assignments');
	const actualContext = await actual.getParentRem();
	assert.ok(actualContext);
	assert.equal(host.plainText(actualContext.text), 'Coursework');
	assert.ok(host.descendants(today).includes(assignment));
	assert.equal(detail.parent, assignment._id);
	assert.equal(finishedDetail.parent, assignment._id);
	assert.equal(excluded.parent, deep._id);
	assert.equal(doneChild.parent, done._id);
	assert.equal(futureChild.parent, future._id);
	assert.equal(project.parent, null);
	assert.deepEqual(checklist.children, []);

	const legacy = host.addRem('', { parent: today, tags: ['rolled'] });
	advance('2026-12-21');
	assert.equal((await engine.run('manual'))?.outcome, 'success');
	assert.ok(host.descendants(currentDoc(host, '2026-12-21')).includes(assignment));
	assert.ok(host.getRem(legacy._id));
	assert.deepEqual(targets(host, today), [project._id]);
});

test('refreshes stale confirmation before mutating the destination', async () => {
	const { host, engine } = await fixture();
	const first = host.addRem('First', { todo: 'Unfinished', tags: ['omniRollover'] });
	const second = host.addRem('Second', { todo: 'Unfinished', tags: ['omniRollover'] });
	const { plan } = await engine.preview();
	await first.setTodoStatus('Finished');
	await second.setText(['Renamed since preview']);
	const before = host.snapshot();
	const result = await engine.run('manual', plan);
	assert.equal(result?.outcome, 'blocked');
	assert.equal(result?.added, 0);
	assert.equal(result?.moved, 0);
	assert.deepEqual(host.snapshot(), before);
	assert.equal(host.getDailyDoc(plan.day), undefined);
	const refreshed = await engine.preview();
	assert.deepEqual(
		refreshed.plan.tasks.map(({ title }) => title),
		['Renamed since preview']
	);
	assert.equal((await engine.run('manual', refreshed.plan))?.outcome, 'success');
	assert.deepEqual(targets(host, currentDoc(host, plan.day)), [second._id]);
});

test('a partial auto run retries on the same local day and reuses the portal', async () => {
	const { host, engine, newEngine } = await fixture();
	const source = host.addRem('Project', { tags: ['omniRollover'] });
	const one = host.addRem('One', { parent: source, todo: 'Unfinished' });
	const two = host.addRem('Two', { parent: source, todo: 'Unfinished' });
	host.failNext('addToPortal', ({ id }) => id === two._id);
	const partial = await engine.run('auto');
	assert.equal(partial?.outcome, 'partial');
	assert.equal(partial?.added, 1);
	const today = currentDoc(host, '2026-12-20');
	assert.deepEqual(targets(host, today), [one._id]);

	const restarted = newEngine();
	const recovered = await restarted.run('auto');
	assert.equal(recovered?.outcome, 'success');
	assert.equal(recovered?.added, 1);
	assert.equal(await restarted.run('auto'), undefined);
	assert.equal(namedChildren(host, today, 'Rolled over').length, 1);
	assert.deepEqual(targets(host, today), [one._id, two._id]);
	assert.equal(
		host.operations.filter(({ method, id }) => method === 'addToPortal' && id === one._id)
			.length,
		1
	);
});

test('automatic checks respect manual-only settings and wait for initial sync', async () => {
	const { host, engine } = await fixture();
	host.setSetting('disable-auto-rollover', true);
	const task = host.addRem('Call clinic', { todo: 'Unfinished', tags: ['omniRollover'] });
	assert.equal(await engine.run('auto'), undefined);
	assert.equal(host.getDailyDoc('2026-12-20'), undefined);
	assert.equal((await engine.preview()).prefs.schedule, 'manual');

	const release = host.blockInitialSync();
	const pending = engine.run('manual');
	try {
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.ok(host.operations.some(({ method }) => method === 'waitForInitialSync'));
		assert.equal(host.getDailyDoc('2026-12-20'), undefined);
	} finally {
		release();
	}
	assert.equal((await pending)?.outcome, 'success');
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-20')), [task._id]);
});

test('a timer and command sharing the engine serialize writes', async () => {
	const { host, engine } = await fixture();
	const task = host.addRem('Do this once', { todo: 'Unfinished', tags: ['omniRollover'] });
	const results = await Promise.all([
		engine.run('auto'),
		engine.run('manual'),
		engine.run('auto'),
	]);
	assert.deepEqual(
		results.map((result) => result?.outcome),
		['success', 'empty', undefined]
	);
	const today = currentDoc(host, '2026-12-20');
	assert.equal(namedChildren(host, today, 'Rolled over').length, 1);
	assert.deepEqual(targets(host, today), [task._id]);
});

test('simultaneous clients sharing synced storage place a task once', async () => {
	const { host, engine, newEngine } = await fixture();
	const task = host.addRem('Work across clients', { todo: 'Unfinished', tags: ['omniRollover'] });
	const results = await Promise.all([engine.run('auto'), newEngine().run('auto')]);
	assert.equal(results.filter((result) => result?.outcome === 'success').length, 1);
	const today = currentDoc(host, '2026-12-20');
	assert.equal(namedChildren(host, today, 'Rolled over').length, 1);
	assert.deepEqual(targets(host, today), [task._id]);
});

test('late storage replication still converges when clients can see the same Rem tree', async () => {
	const { host, engine } = await fixture();
	const task = host.addRem('One report', { todo: 'Unfinished', tags: ['omniRollover'] });
	// Neither client can see the other's lease until their storage syncs.
	// Rem updates arrive first, as can happen on devices with different queues.
	const otherStorage = new FakeHost().plugin.storage;
	const client = Object.assign(Object.create(host.plugin) as typeof host.plugin, {
		storage: otherStorage,
	});
	const second = createEngine(client, () => new Date('2026-12-20T09:30:00'));
	await Promise.all([engine.run('auto'), second.run('auto')]);
	const today = currentDoc(host, '2026-12-20');
	assert.equal(namedChildren(host, today, 'Rolled over').length, 1);
	assert.deepEqual(targets(host, today), [task._id]);

	for (const name of ['rollover.writer.v2', 'rollover.last-day.v2']) {
		const key = await scopedKey(client, name);
		await host.plugin.storage.setSynced(key, await otherStorage.getSynced(key));
	}
	assert.equal((await engine.run('manual'))?.outcome, 'empty');
	assert.deepEqual(targets(host, today), [task._id]);
});

test('a clock offset does not let another device take an active write claim', async () => {
	const { host, engine } = await fixture();
	host.addRem('Report', { todo: 'Unfinished', tags: ['omniRollover'] });
	const key = await scopedKey(host.plugin, 'rollover.writer.v2');
	await host.plugin.storage.setSynced(key, {
		id: 'slightly-faster-clock',
		expires: new Date('2026-12-20T09:31:08').getTime(),
	});
	assert.equal((await engine.run('manual'))?.outcome, 'blocked');
	assert.equal(host.getDailyDoc('2026-12-20'), undefined);
});

test('a client can recover when the write intent of a crashed client expires', async () => {
	const { host, engine, advance, newEngine } = await fixture();
	const task = host.addRem('Recover interrupted work', {
		todo: 'Unfinished',
		tags: ['omniRollover'],
	});
	const key = await scopedKey(host.plugin, 'rollover.writer.v2');
	await host.plugin.storage.setSynced(key, {
		id: 'crashed-client',
		expires: new Date('2026-12-20T09:31:00').getTime(),
	});
	await engine.run('auto');
	assert.equal(host.getDailyDoc('2026-12-20'), undefined);
	advance('2026-12-20', '09:32:00');
	assert.equal((await newEngine().run('auto'))?.outcome, 'success');
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-20')), [task._id]);
});

test('an upgrade keeps the saved 23:00 schedule and distinguishes dates across months', async () => {
	const { host, engine, advance } = await fixture('2026-12-01');
	host.setSetting('autoRollover', '23:00');
	await host.plugin.storage.setSynced('lastAutoRolloverTime', '2026-11-30');
	host.addRem('Finish upgrade', { todo: 'Unfinished', tags: ['omniRollover'] });
	assert.equal((await engine.preview()).prefs.schedule, 'at-time');
	assert.equal(await engine.run('auto'), undefined);
	advance('2026-12-01', '23:00:00');
	assert.equal((await engine.run('auto'))?.outcome, 'success');
	advance('2027-01-01');
	assert.equal((await engine.run('auto'))?.outcome, 'success');
	assert.equal(await engine.run('auto'), undefined);
});

test('a missing fixed destination blocks writes until reset', async () => {
	const { host, engine } = await fixture();
	host.setSetting('include-daily-docs', false);
	const target = host.addRem('Weekly agenda', { document: true });
	const key = await scopedKey(host.plugin, DESTINATION_KEY);
	await host.plugin.storage.setSynced(key, target._id);
	const task = host.addRem('Confirm agenda', { todo: 'Unfinished', tags: ['omniRollover'] });
	assert.equal((await engine.run('manual'))?.destinationId, target._id);
	assert.deepEqual(targets(host, target), [task._id]);
	assert.equal((await engine.run('manual'))?.outcome, 'empty');
	assert.equal(namedChildren(host, target, 'Rolled over').length, 1);
	await target.remove();

	assert.ok((await engine.preview()).plan.blocked);
	assert.equal((await engine.run('manual'))?.outcome, 'blocked');
	assert.equal(host.getDailyDoc('2026-12-20'), undefined);
	await host.plugin.storage.setSynced(key, null);
	assert.equal((await engine.run('manual'))?.outcome, 'success');
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-20')), [task._id]);
});

test('Labs keep dated reminders and upcoming views separate from Today and retain selected open tasks', async () => {
	const { host, engine, advance } = await fixture();
	host.setSetting('labs-reminders', true);
	host.setSetting('labs-upcoming', true);
	host.setSetting('labs-keep', true);
	host.setSetting('dateLimit', 1);
	const yesterday = host.addDailyDoc('2026-12-19');
	const retained = host.addRem('Retain past lookback', { parent: yesterday, todo: 'Unfinished' });
	const later = host.addRem('Remind after holiday', { todo: 'Unfinished' });
	await setReminder(host.plugin, later._id, '2026-12-22');
	const future = host.addDailyDoc('2026-12-23');
	const futureTask = host.addRem('Work on December 23', { parent: future, todo: 'Unfinished' });

	const preview = await engine.preview(true);
	assert.deepEqual(
		preview.plan.tasks.map(({ id }) => id),
		[retained._id]
	);
	assert.deepEqual(
		preview.upcoming?.map(({ id }) => id),
		[later._id, futureTask._id]
	);
	const agenda = host.addRem('Agenda', { document: true });
	assert.ok(preview.upcoming);
	const today = new Date('2026-12-20T09:30:00');
	await insertUpcoming(host.plugin, agenda._id, preview.upcoming, today);
	await insertUpcoming(host.plugin, agenda._id, preview.upcoming, today);
	assert.deepEqual(targets(host, agenda), [later._id, futureTask._id]);
	assert.equal(later.parent, null);
	assert.equal(futureTask.parent, future._id);
	assert.equal((await engine.run('manual'))?.outcome, 'success');
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-20')), [retained._id]);

	advance('2026-12-22');
	const next = await engine.preview(true);
	assert.deepEqual(
		new Set(next.plan.tasks.map(({ id }) => id)),
		new Set([retained._id, later._id])
	);
	assert.equal(next.plan.tasks.find(({ id }) => id === retained._id)?.source.kind, 'kept');
	assert.equal(next.plan.tasks.find(({ id }) => id === later._id)?.source.kind, 'reminder');
	assert.equal((await engine.run('manual'))?.outcome, 'success');
	await dismissKept(host.plugin, retained._id);
	await later.setTodoStatus('Finished');
	advance('2026-12-23');
	const final = await engine.preview(true);
	assert.ok(
		!final.plan.tasks.some(({ id }) => [retained._id, later._id, futureTask._id].includes(id))
	);
	assert.deepEqual(targets(host, agenda), [later._id, futureTask._id]);
});

test('a native reference view neither hides a tagged checkbox nor appears as a skipped task', async () => {
	const { host, engine, advance } = await fixture();
	const task = host.addRem('Follow up', { todo: 'Unfinished', tags: ['omniRollover'] });
	const backlink = host.addRem('', { parent: task, portal: true });
	await backlink.setText(['query:', { i: 'q', _id: task._id }]);
	const review = await engine.preview();
	assert.deepEqual(
		review.plan.tasks.map((item) => item.id),
		[task._id]
	);
	assert.equal(review.plan.skipped.length, 0);
	assert.equal((await engine.run('manual'))?.added, 1);
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-20')), [task._id]);
	advance('2026-12-21');
	assert.equal((await engine.run('auto'))?.added, 1);
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-21')), [task._id]);
	assert.deepEqual(task.children, [backlink._id]);
});

test('fixed destinations respect excluded branches and a document converted to a normal Rem', async () => {
	const { host, engine } = await fixture();
	const branch = host.addRem('Private', { tags: ['doNotRollover'] });
	const agenda = host.addRem('Agenda', { document: true, parent: branch });
	await host.plugin.storage.setSynced(await scopedKey(host.plugin, DESTINATION_KEY), agenda._id);
	host.addRem('Schedule visit', { todo: 'Unfinished', tags: ['omniRollover'] });
	assert.match((await engine.preview()).plan.blocked ?? '', /excluded/);
	assert.equal((await engine.run('auto'))?.outcome, 'blocked');
	await agenda.setIsDocument(false);
	assert.match((await engine.preview()).plan.blocked ?? '', /unavailable/);
	assert.equal((await engine.run('manual'))?.outcome, 'blocked');
	assert.deepEqual(agenda.children, []);
});

test('an Upcoming view in a fixed agenda does not consume a due reminder', async () => {
	const { host, engine, advance } = await fixture();
	host.setSetting('labs-reminders', true);
	host.setSetting('labs-upcoming', true);
	const agenda = host.addRem('Weekly agenda', { document: true });
	await host.plugin.storage.setSynced(await scopedKey(host.plugin, DESTINATION_KEY), agenda._id);
	const task = host.addRem('Prepare for fieldwork', { todo: 'Unfinished' });
	await setReminder(host.plugin, task._id, '2026-12-21');
	const preview = await engine.preview();
	assert.ok(preview.upcoming);
	assert.equal(await engine.insert(agenda._id, preview.upcoming), 1);
	assert.equal((await engine.run('manual'))?.added, 0);
	advance('2026-12-21');
	assert.equal((await engine.run('auto'))?.added, 1);
	assert.equal((await engine.run('manual'))?.added, 0);
	for (const title of ['Upcoming', 'Rolled over']) {
		const sections = namedChildren(host, agenda, title);
		assert.equal(sections.length, 1);
		assert.deepEqual(targets(host, sections[0]), [task._id]);
	}
});

test('changing to Manual only during discovery cancels a pending automatic run', async () => {
	const { host, engine } = await fixture();
	const task = host.addRem('Leave this here', { todo: 'Unfinished', tags: ['omniRollover'] });
	const status = task.getTodoStatus.bind(task);
	task.getTodoStatus = async () => {
		host.setSetting('disable-auto-rollover', true);
		return status();
	};
	assert.equal((await engine.run('auto'))?.outcome, 'blocked');
	assert.equal(host.getDailyDoc('2026-12-20'), undefined);
	assert.equal(await engine.run('auto'), undefined);
	assert.equal((await engine.run('manual'))?.added, 1);
});

test('a settings event interrupts further writes without marking the day complete', async () => {
	const { host, engine } = await fixture();
	const source = host.addRem('Project', { tags: ['omniRollover'] });
	const first = host.addRem('First', { parent: source, todo: 'Unfinished' });
	const other = host.addRem('Second', { parent: source, todo: 'Unfinished' });
	const link = first.addToPortal.bind(first);
	first.addToPortal = async (portal) => {
		await link(portal);
		host.setSetting('group-portals', false);
		engine.settingsChanged();
	};
	const partial = await engine.run('auto');
	assert.equal(partial?.outcome, 'partial');
	const today = currentDoc(host, '2026-12-20');
	assert.deepEqual(targets(host, today), [first._id]);
	assert.equal((await engine.run('auto'))?.added, 1);
	assert.deepEqual(targets(host, today), [first._id, other._id]);
});

test('switching knowledge bases mid-write cannot consume a reminder or finish the wrong day', async () => {
	const { host, engine } = await fixture();
	host.setSetting('labs-reminders', true);
	host.setSetting('labs-keep', true);
	const task = host.addRem('Remember', { todo: 'Unfinished' });
	await setReminder(host.plugin, task._id, '2026-12-20');
	const link = task.addToPortal.bind(task);
	const originalKey = await scopedKey(host.plugin, 'rollover.v2.labs');
	const get = host.getPowerup.bind(host);
	const otherScope = host.addRem('Other knowledge base');
	task.addToPortal = async (portal) => {
		await link(portal);
		host.getPowerup = (code) => (code === 'omniRollover' ? otherScope : get(code));
	};
	assert.equal((await engine.run('auto'))?.outcome, 'partial');
	assert.deepEqual(await host.plugin.storage.getSynced(originalKey), {
		reminders: { [task._id]: '2026-12-20' },
		kept: [],
		dismissed: [],
	});
	for (const name of ['rollover.v2.labs', 'rollover.last-day.v2']) {
		assert.equal(
			await host.plugin.storage.getSynced(await scopedKey(host.plugin, name)),
			undefined
		);
	}
	host.getPowerup = get;
	assert.equal((await engine.run('auto'))?.outcome, 'empty');
	assert.equal(await engine.run('auto'), undefined);
});

test('a new writer claim during the last portal link leaves the automatic date retryable', async () => {
	const { host, engine } = await fixture();
	const task = host.addRem('Shared', { todo: 'Unfinished', tags: ['omniRollover'] });
	const claim = await scopedKey(host.plugin, 'rollover.writer.v2');
	const link = task.addToPortal.bind(task);
	task.addToPortal = async (portal) => {
		await link(portal);
		await host.plugin.storage.setSynced(claim, { id: 'other-client', expires: 0 });
	};
	assert.equal((await engine.run('auto'))?.outcome, 'partial');
	assert.equal((await engine.run('auto'))?.outcome, 'empty');
	assert.equal(await engine.run('auto'), undefined);
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-20')), [task._id]);
});

test('renaming the source or saved destination requires a refreshed preview', async () => {
	const { host, engine } = await fixture();
	const source = host.addRem('Project', { tags: ['omniRollover'] });
	const agenda = host.addRem('Agenda', { document: true });
	await host.plugin.storage.setSynced(await scopedKey(host.plugin, DESTINATION_KEY), agenda._id);
	host.addRem('Visit', { parent: source, todo: 'Unfinished' });
	for (const rem of [source, agenda]) {
		const { plan } = await engine.preview();
		await rem.setText(['New name']);
		assert.equal((await engine.run('manual', plan))?.outcome, 'blocked');
		assert.deepEqual(agenda.children, []);
	}
});

test('loss of read access after selection leaves the automatic date eligible for retry', async () => {
	const { host, engine } = await fixture();
	const task = host.addRem('Research', { todo: 'Unfinished', tags: ['omniRollover'] });
	const findOne = host.plugin.rem.findOne;
	let missing = true;
	host.plugin.rem.findOne = async (id) => {
		if (id === task._id && missing) {
			missing = false;
			return;
		}
		return findOne(id);
	};
	assert.equal((await engine.run('auto'))?.outcome, 'failed');
	assert.equal(host.getDailyDoc('2026-12-20'), undefined);
	assert.equal((await engine.run('auto'))?.outcome, 'success');
	assert.deepEqual(targets(host, currentDoc(host, '2026-12-20')), [task._id]);
});

test('a checkbox on a Daily Doc never carries the whole document into Today', async () => {
	for (const portalMode of [true, false]) {
		const { host, engine } = await fixture();
		host.setSetting('portal-mode', portalMode);
		const day = host.addDailyDoc('2026-12-19');
		const folder = day.parent;
		await day.setTodoStatus('Unfinished');
		const note = host.addRem('Private journal', { parent: day });
		const task = host.addRem('Send results', { parent: day, todo: 'Unfinished' });
		const { plan } = await engine.preview();
		assert.deepEqual(
			plan.tasks.map((row) => row.id),
			[task._id]
		);
		assert.ok(
			plan.skipped.some((item) => item.id === day._id && item.reason === 'daily-title')
		);
		assert.equal((await engine.run('manual', plan))?.outcome, 'success');
		const today = currentDoc(host, '2026-12-20');
		assert.equal(day.parent, folder);
		assert.equal(note.parent, day._id);
		assert.ok(!host.descendants(today).includes(day));
		assert.deepEqual(targets(host, today), portalMode ? [task._id] : []);
		assert.equal(host.descendants(today).includes(task), !portalMode);
	}
});
