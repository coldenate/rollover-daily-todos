import type { ReactRNPlugin } from '@remnote/plugin-sdk';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dayKey, shiftDay, validDay } from '../src/core/calendar';
import { isDue, markDay, nextRunLabel, readLastDay } from '../src/core/schedule';
import type { Preferences } from '../src/domain';
import { scopedKey } from '../src/remnote/host';
import { DESTINATION_KEY, readPreferences, registerSettings } from '../src/remnote/settings';

const prefs: Preferences = {
	schedule: 'first-use',
	time: '23:00',
	lookback: 7,
	includeDaily: true,
	portalMode: true,
	groupBySource: true,
	debug: false,
	labs: { reminders: false, upcoming: false, keep: false },
};
const timed = { ...prefs, schedule: 'at-time' } as const;

async function inTimeZone(zone: string, run: () => void | Promise<void>): Promise<void> {
	const previous = process.env.TZ;
	process.env.TZ = zone;
	try {
		await run();
	} finally {
		if (previous === undefined) delete process.env.TZ;
		else process.env.TZ = previous;
	}
}

function mockPlugin(omniId = 'example-omni', storage = new Map<string, unknown>()) {
	const settings = new Map<string, unknown>();
	const registered = new Map<string, { title: string; defaultValue?: unknown }>();
	const register = async (setting: { id: string; title: string; defaultValue?: unknown }) => {
		registered.set(setting.id, setting);
	};
	const plugin = {
		powerup: {
			getPowerupByCode: async (code: string) => {
				assert.equal(code, 'omniRollover');
				return { _id: omniId };
			},
		},
		settings: {
			registerDropdownSetting: register,
			registerStringSetting: register,
			registerBooleanSetting: register,
			registerNumberSetting: register,
			getSetting: async (key: string) =>
				settings.has(key) ? settings.get(key) : registered.get(key)?.defaultValue,
		},
		storage: {
			getSynced: async (key: string) => storage.get(key),
			setSynced: async (key: string, value: unknown) => storage.set(key, value),
		},
	} as unknown as ReactRNPlugin;
	return { plugin, settings, registered, storage };
}

test('local day keys and calendar arithmetic handle month, year and DST boundaries', async () => {
	await inTimeZone('Asia/Tokyo', () => {
		assert.equal(dayKey(new Date('2026-12-31T15:05:00Z')), '2027-01-01');
		assert.equal(shiftDay('2027-01-01', -1), '2026-12-31');
	});
	await inTimeZone('America/New_York', () => {
		assert.equal(shiftDay('2026-03-08', 1), '2026-03-09');
		assert.equal(shiftDay('2026-11-02', -1), '2026-11-01');
	});
	assert.equal(shiftDay('2024-02-28', 2), '2024-03-01');
	assert.equal(validDay('2024-02-29'), true);
	assert.equal(validDay('2026-02-29'), false);
	assert.equal(validDay('2026-01-32'), false);
	assert.equal(validDay('2026-1-02'), false);
	assert.throws(() => shiftDay('2026-02-29', 1), RangeError);
});

test('first use runs without history, suppresses repeats, and manual-only never becomes due', () => {
	const now = new Date(2026, 1, 5, 11);
	assert.equal(isDue(prefs, now), true);
	assert.equal(isDue(prefs, now, '2026-01-05'), true);
	assert.equal(isDue(prefs, now, '2026-02-05'), false);
	assert.equal(isDue(prefs, now, '2026-02-06'), false);
	assert.equal(nextRunLabel(prefs, now, '2026-02-05'), 'Tomorrow on first synced use');
	assert.equal(nextRunLabel(prefs, now), 'On the next synced check');
	const manual = { ...prefs, schedule: 'manual' } as const;
	assert.equal(isDue(manual, now), false);
	assert.equal(nextRunLabel(manual, now), 'Manual only');
});

test('timed runs honor the clock and catch up missed days into Today', () => {
	const before = new Date(2026, 0, 1, 22, 59);
	const at = new Date(2026, 0, 1, 23);
	assert.equal(isDue(timed, before), false);
	assert.equal(isDue(timed, before, '2025-12-31'), false);
	assert.equal(isDue(timed, before, '2025-12-30'), true);
	assert.equal(isDue(timed, at, '2025-12-31'), true);
	assert.equal(isDue(timed, at, '2026-01-01'), false);
	assert.equal(nextRunLabel(timed, before), 'Today at 23:00 (local time)');
	assert.equal(nextRunLabel(timed, at, '2026-01-01'), 'Tomorrow at 23:00 (local time)');
});

test('timed runs use the first repeated time and move skipped times forward by the gap', async () => {
	await inTimeZone('America/New_York', () => {
		const spring = { ...timed, time: '02:30' };
		assert.equal(isDue(spring, new Date('2026-03-08T07:29:59Z')), false);
		assert.equal(isDue(spring, new Date('2026-03-08T07:30:00Z')), true);
		const fall = { ...timed, time: '01:30' };
		assert.equal(isDue(fall, new Date('2026-11-01T05:29:59Z')), false);
		assert.equal(isDue(fall, new Date('2026-11-01T05:30:00Z')), true);
		const repeatedHour = new Date('2026-11-01T06:05:00Z');
		assert.equal(isDue(fall, repeatedHour), true);
		assert.equal(isDue(fall, repeatedHour, '2026-11-01'), false);
	});
});

test('fresh settings use first synced use and all Labs start disabled', async () => {
	const { plugin, registered, storage } = mockPlugin();
	await registerSettings(plugin);
	assert.deepEqual(await readPreferences(plugin), { ...prefs, destinationId: undefined });
	assert.equal(registered.get('autoRollover')?.defaultValue, '');
	assert.deepEqual(
		[...registered.values()]
			.map(({ title }) => title)
			.filter((title) => title.startsWith('Labs · ')),
		['Labs · Remind me on…', 'Labs · Upcoming', 'Labs · Keep until done']
	);
	assert.equal(storage.size, 0);
});

test('saved 23:00, custom times, and explicit manual and first-use choices survive migration', async () => {
	const { plugin, settings, storage } = mockPlugin();
	await registerSettings(plugin);
	settings.set('autoRollover', '23:00');
	assert.equal((await readPreferences(plugin)).schedule, 'at-time');
	settings.set('autoRollover', '7:05:10');
	assert.equal((await readPreferences(plugin)).time, '07:05:10');
	settings.set('rollover-schedule', 'first-use');
	assert.equal((await readPreferences(plugin)).schedule, 'first-use');
	settings.set('disable-auto-rollover', true);
	assert.equal((await readPreferences(plugin)).schedule, 'manual');
	settings.clear();
	storage.set('lastRollover', 1_750_000_000_000);
	assert.equal((await readPreferences(plugin)).schedule, 'at-time');
	assert.equal((await readPreferences(plugin)).time, '23:00');
	storage.clear();
	settings.set('rollover-schedule', 'at-time');
	assert.equal((await readPreferences(plugin)).time, '23:00');
});

test('changing placement or source preferences on a new install leaves its schedule alone', async () => {
	const { plugin, settings, storage } = mockPlugin();
	await registerSettings(plugin);
	settings.set('dateLimit', 0);
	settings.set('include-daily-docs', false);
	settings.set('portal-mode', false);
	settings.set('group-portals', false);
	settings.set('labs-upcoming', true);
	storage.set(await scopedKey(plugin, DESTINATION_KEY), 'fixed-rem');
	assert.deepEqual(await readPreferences(plugin), {
		...prefs,
		lookback: 0,
		includeDaily: false,
		portalMode: false,
		groupBySource: false,
		destinationId: 'fixed-rem',
		labs: { ...prefs.labs, upcoming: true },
	});
});

test('legacy run dates are converted locally and a scoped v2 marker takes precedence', async () => {
	await inTimeZone('America/Los_Angeles', async () => {
		const { plugin, storage } = mockPlugin();
		storage.set('lastAutoRolloverTime', '2026-06-01T01:00:00.000Z');
		storage.set('lastRolloverTime', new Date('2026-05-01T01:00:00Z'));
		storage.set('lastRollover', '2026-02-30');
		storage.set('mostRecentAutoRollover', '2026-06-23T01:00:00Z');
		assert.equal(await readLastDay(plugin), '2026-05-31');
		await markDay(plugin, '2026-06-01');
		await markDay(plugin, '2026-05-31');
		assert.equal(await readLastDay(plugin), '2026-06-01');
		assert.equal(storage.get(await scopedKey(plugin, 'rollover.last-day.v2')), '2026-06-01');
		assert.equal(storage.get('lastAutoRolloverTime'), '2026-06-01T01:00:00.000Z');
		await assert.rejects(markDay(plugin, '2026-02-30'), RangeError);
	});
});

test('destinations and v2 run days belong to the knowledge base within shared synced storage', async () => {
	const first = mockPlugin();
	const second = mockPlugin('other-omni', first.storage);
	first.storage.set(await scopedKey(first.plugin, DESTINATION_KEY), 'fixed-rem');
	await markDay(first.plugin, '2026-06-01');
	assert.equal((await readPreferences(first.plugin)).destinationId, 'fixed-rem');
	assert.equal((await readPreferences(second.plugin)).destinationId, undefined);
	assert.equal(await readLastDay(first.plugin), '2026-06-01');
	assert.equal(await readLastDay(second.plugin), undefined);
});

test('switching temporarily to Today keeps the saved destination available', async () => {
	const { plugin, settings, storage } = mockPlugin();
	await registerSettings(plugin);
	const key = await scopedKey(plugin, DESTINATION_KEY);
	storage.set(key, 'my-agenda');
	assert.equal((await readPreferences(plugin)).destinationId, 'my-agenda');
	settings.set('use-saved-destination', false);
	assert.equal((await readPreferences(plugin)).destinationId, undefined);
	settings.set('use-saved-destination', true);
	assert.equal((await readPreferences(plugin)).destinationId, 'my-agenda');
});
