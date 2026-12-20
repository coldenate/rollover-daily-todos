import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginRem } from '@remnote/plugin-sdk';
import { shiftDay } from '../src/core/calendar';
import type { LabState, Preferences } from '../src/domain';
import { discover } from '../src/remnote/discover';
import { FakeHost, type FakeRem } from './fakeHost';

const day = '2026-03-09';
const preferences: Preferences = {
	schedule: 'first-use',
	time: '23:00',
	lookback: 7,
	includeDaily: true,
	portalMode: false,
	groupBySource: true,
	debug: false,
	labs: { reminders: false, upcoming: true, keep: false },
};
const noLabTasks: LabState = { reminders: {}, kept: [], dismissed: [] };

function addTask(host: FakeHost, text: string, parent: FakeRem, tags?: string[]) {
	return host.addRem(text, { parent, tags, todo: 'Unfinished' });
}

test('a decade of dated notes uses bounded reads and opens only outlines in either date window', async () => {
	const host = new FakeHost();
	const expectedDaily: Array<[string, string]> = [];
	const expectedUpcoming: Array<[string, string]> = [];
	let dateSlotReads = 0;
	let dateSlotReadsInFlight = 0;
	let peakDateSlotReads = 0;
	for (let offset = -3650; offset <= 14; offset += 1) {
		const date = shiftDay(day, offset);
		const note = host.addDailyDoc(date, `Journal entry ${offset + 3651}`);
		const readProperty = note.getPowerupProperty.bind(note);
		note.getPowerupProperty = async (code, slot) => {
			dateSlotReads += 1;
			dateSlotReadsInFlight += 1;
			peakDateSlotReads = Math.max(peakDateSlotReads, dateSlotReadsInFlight);
			try {
				return await readProperty(code, slot);
			} finally {
				dateSlotReadsInFlight -= 1;
			}
		};
		const outline = host.addRem('Notes from the day', { parent: note });
		const first = addTask(host, 'Review notes', outline);
		const second = addTask(host, 'Follow up', outline);
		if (offset < 0 && offset >= -7) {
			expectedDaily.unshift([first._id, note._id], [second._id, note._id]);
		} else if (offset > 0 && offset <= 7) {
			expectedUpcoming.push([first._id, date], [second._id, date]);
		} else {
			note.getChildrenRem = async () => assert.fail(`Scanned the outline for ${date}`);
		}
	}

	const firstPreview = await discover(host.plugin, preferences, day, noLabTasks, true);
	assert.equal(firstPreview.plan.destination.id, host.getDailyDoc(day)?._id);
	assert.deepEqual(
		firstPreview.plan.tasks.map((task) => [task.id, task.source.id]),
		expectedDaily
	);
	assert.deepEqual(
		firstPreview.upcoming.map((task) => [task.id, task.due]),
		expectedUpcoming
	);
	assert.ok(peakDateSlotReads <= 128, `Started ${peakDateSlotReads} concurrent date slot reads`);

	dateSlotReads = 0;
	assert.deepEqual(await discover(host.plugin, preferences, day, noLabTasks, true), firstPreview);
	assert.ok(dateSlotReads < 100, `Repeated preview read ${dateSlotReads} date slots`);
	assert.deepEqual(host.operations, []);
});

test('deep Daily and overlapping Omni outlines preserve order, paths, and branch protections', async () => {
	const host = new FakeHost();
	const yesterday = host.addDailyDoc(shiftDay(day, -1));
	const dailyParent = addTask(host, 'Research notes', yesterday);
	const dailyPath = [{ id: dailyParent._id, title: 'Research notes' }];
	let outline = dailyParent;
	for (let level = 1; level <= 1024; level += 1) {
		const title = `Daily outline ${level}`;
		outline = host.addRem(title, { parent: outline });
		dailyPath.push({ id: outline._id, title });
	}
	const first = addTask(host, 'Draft findings', outline);
	const excluded = host.addRem('Reference material', {
		parent: outline,
		tags: ['doNotRollover'],
	});
	const excludedTask = addTask(host, 'Keep this here', excluded, ['omniRollover']);
	const second = addTask(host, 'Review findings', outline);
	const last = addTask(host, 'Send the summary', yesterday);

	const omniPath = [];
	const omniRoots = new Set<string>();
	for (let level = 0; level <= 512; level += 1) {
		const title = `Project outline ${level}`;
		const tagged = level % 16 === 0;
		outline = host.addRem(title, { parent: outline, tags: tagged ? ['omniRollover'] : [] });
		omniPath.push({ id: outline._id, title });
		if (tagged) omniRoots.add(outline._id);
	}
	const projectFirst = addTask(host, 'Prepare interview questions', outline);
	const completed = host.addRem('Previous interviews', { parent: outline, todo: 'Finished' });
	const completedTask = addTask(host, 'Old interview task', completed, ['omniRollover']);
	const projectSecond = addTask(host, 'Schedule the interviews', outline);

	const outlineReads = new Map<string, number>();
	for (const rem of host.allRems()) {
		const getChildren = rem.getChildrenRem.bind(rem);
		rem.getChildrenRem = async () => {
			outlineReads.set(rem._id, (outlineReads.get(rem._id) ?? 0) + 1);
			return getChildren();
		};
	}

	const { plan } = await discover(host.plugin, preferences, day, noLabTasks);
	assert.deepEqual(
		plan.tasks.map((task) => [task.id, task.action]),
		[
			[first._id, 'move'],
			[second._id, 'move'],
			[last._id, 'move'],
			[projectFirst._id, 'portal'],
			[projectSecond._id, 'portal'],
		]
	);
	for (const task of plan.tasks.slice(0, 2)) {
		assert.equal(task.source.id, yesterday._id);
		assert.equal(task.parentId, dailyPath.at(-1)?.id);
		assert.deepEqual(task.path, dailyPath);
	}
	for (const task of plan.tasks.slice(3)) {
		assert.ok(omniRoots.has(task.source.id));
		const sourceIndex = omniPath.findIndex((item) => item.id === task.source.id);
		assert.equal(task.parentId, outline._id);
		assert.deepEqual(task.path, omniPath.slice(sourceIndex + 1));
	}
	for (const [id, reason] of [
		[dailyParent._id, 'protected'],
		[excludedTask._id, 'excluded'],
		[completedTask._id, 'completed'],
	]) {
		assert.ok(plan.skipped.some((skip) => skip.id === id && skip.reason === reason));
	}
	for (const [id, reads] of outlineReads) {
		assert.ok(reads <= 2, `Read the children of ${id} ${reads} times`);
	}
	assert.deepEqual(host.operations, []);
});

test('nested Omni tags reuse traversal work when descendants are returned first', async () => {
	const host = new FakeHost();
	const depth = 256;
	let outline = host.addRem('Project', { tags: ['omniRollover'] });
	for (let level = 1; level < depth; level += 1) {
		outline = host.addRem(`Outline ${level}`, { parent: outline, tags: ['omniRollover'] });
	}
	const openTask = addTask(host, 'Review the project', outline);

	// Count visits through the host-facing SDK views, including graph work that
	// reuses a Rem already read from the host.
	let traversalReads = 0;
	function observeTraversal(rem: PluginRem): PluginRem {
		return new Proxy(rem, {
			get(target, key, receiver) {
				if (key === 'parent' || key === 'type') traversalReads += 1;
				if (key === 'getChildrenRem') {
					return async () => (await target.getChildrenRem()).map(observeTraversal);
				}
				return Reflect.get(target, key, receiver);
			},
		});
	}
	const readPowerup = host.plugin.powerup.getPowerupByCode;
	host.plugin.powerup.getPowerupByCode = async (code) => {
		const tag = await readPowerup(code);
		if (code !== 'omniRollover' || !tag) return tag;
		return new Proxy(tag, {
			get(target, key, receiver) {
				if (key === 'taggedRem') {
					return async () => (await target.taggedRem()).reverse().map(observeTraversal);
				}
				return Reflect.get(target, key, receiver);
			},
		});
	};

	const { plan } = await discover(host.plugin, preferences, day, noLabTasks);
	assert.deepEqual(
		plan.tasks.map((task) => ({ id: task.id, sourceId: task.source.id, path: task.path })),
		[{ id: openTask._id, sourceId: outline._id, path: [] }]
	);
	assert.ok(
		traversalReads <= depth * 16,
		`Read ${traversalReads} outline fields at depth ${depth}`
	);
});
