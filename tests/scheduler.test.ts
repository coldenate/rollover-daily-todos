import type { ReactRNPlugin } from '@remnote/plugin-sdk';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { dayKey } from '../src/core/calendar';
import { markDay, readLastDay } from '../src/core/schedule';
import type { RunResult } from '../src/domain';
import type { Engine } from '../src/engine';
import { startScheduler } from '../src/remnote/scheduler';

const RETRY = 5 * 60_000;

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((release) => {
		resolve = release;
	});
	return { promise, resolve };
}

function fixture(t: TestContext, now = new Date(2026, 3, 6, 10)) {
	t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
	const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
	const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
	const removeWindowListener = t.mock.method(win, 'removeEventListener');
	const removeDocumentListener = t.mock.method(doc, 'removeEventListener');
	const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
	Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
	Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });

	const settings = new Map<string, unknown>([['rollover-schedule', 'first-use']]);
	const storage = new Map<string, unknown>();
	const getSetting = t.mock.fn(async (id: string) => settings.get(id));
	const sync = t.mock.fn(async () => {});
	const toast = t.mock.fn(async (_message: string) => {});
	const registerOptional = t.mock.fn(async () => {});
	const run = t.mock.fn<Engine['run']>(async () => undefined);
	const engine = { run } as unknown as Engine;
	const plugin = {
		app: { waitForInitialSync: sync, toast },
		powerup: { getPowerupByCode: async () => ({ _id: 'omni-test-id' }) },
		settings: { getSetting },
		storage: {
			getSynced: async (key: string) => storage.get(key),
			setSynced: async (key: string, value: unknown) => storage.set(key, value),
		},
	} as unknown as ReactRNPlugin;
	let scheduler: ReturnType<typeof startScheduler> | undefined;
	t.after(() => {
		scheduler?.stop();
		if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
		else Reflect.deleteProperty(globalThis, 'window');
		if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
		else Reflect.deleteProperty(globalThis, 'document');
	});
	return {
		win,
		doc,
		settings,
		plugin,
		getSetting,
		sync,
		toast,
		registerOptional,
		run,
		removeWindowListener,
		removeDocumentListener,
		start: () => (scheduler = startScheduler(plugin, engine, registerOptional)),
		advance: async (ms: number) => {
			t.mock.timers.tick(ms);
			await new Promise<void>((resolve) => setImmediate(resolve));
		},
	};
}

function result(outcome: RunResult['outcome'], message: string): RunResult {
	return { outcome, message, at: new Date().toISOString(), added: 0, moved: 0, skipped: 0 };
}

test('activation waits for sync and deactivation removes listeners and pending work', async (t) => {
	const host = fixture(t);
	const sync = deferred<void>();
	host.sync.mock.mockImplementation(() => sync.promise);
	const scheduler = host.start();
	await host.advance(0);
	host.win.dispatchEvent(new Event('pageshow'));
	host.win.dispatchEvent(new Event('online'));
	scheduler.settingsChanged();
	await host.advance(800);
	assert.equal(host.sync.mock.callCount(), 1);
	assert.equal(host.getSetting.mock.callCount(), 0);
	assert.equal(host.registerOptional.mock.callCount(), 0);

	scheduler.stop();
	sync.resolve();
	host.win.dispatchEvent(new Event('pageshow'));
	await host.advance(RETRY);
	assert.equal(host.removeDocumentListener.mock.callCount(), 1);
	assert.equal(host.removeWindowListener.mock.callCount(), 2);
	assert.equal(host.getSetting.mock.callCount(), 0);
	assert.equal(host.run.mock.callCount(), 0);
});

test('settings edits made during an active check coalesce and rerun with new schedule and Labs', async (t) => {
	const host = fixture(t);
	const staleSchedule = deferred<string>();
	let scheduleReads = 0;
	host.getSetting.mock.mockImplementation(async (id) => {
		if (id === 'rollover-schedule' && ++scheduleReads === 1) return staleSchedule.promise;
		return host.settings.get(id);
	});
	const labs: unknown[] = [];
	host.registerOptional.mock.mockImplementation(async () => {
		labs.push(host.settings.get('labs-upcoming'));
	});
	const scheduler = host.start();
	await host.advance(0);
	assert.equal(scheduleReads, 1);
	host.settings.set('labs-upcoming', true);
	scheduler.settingsChanged();
	scheduler.settingsChanged();
	host.win.dispatchEvent(new Event('online'));
	host.doc.dispatchEvent(new Event('visibilitychange'));
	staleSchedule.resolve('manual');
	await host.advance(0);
	await host.advance(249);
	assert.equal(host.run.mock.callCount(), 0);
	await host.advance(1);
	assert.equal(host.run.mock.callCount(), 1);
	assert.equal(scheduleReads, 2);
	await host.advance(100);
	assert.deepEqual(labs, [true]);
});

test('manual-only suppresses auto even across resume, and a later edit enables it', async (t) => {
	const host = fixture(t);
	host.settings.set('disable-auto-rollover', true);
	const scheduler = host.start();
	await host.advance(0);
	host.win.dispatchEvent(new Event('pageshow'));
	await host.advance(250);
	assert.equal(host.run.mock.callCount(), 0);

	host.settings.set('disable-auto-rollover', false);
	scheduler.settingsChanged();
	await host.advance(350);
	assert.deepEqual(
		host.run.mock.calls.map((call) => call.arguments),
		[['auto']]
	);
});

test('a pending optional registration cannot hold up a due run', async (t) => {
	const host = fixture(t);
	const optional = deferred<void>();
	host.registerOptional.mock.mockImplementation(() => optional.promise);
	host.start();
	await host.advance(0);
	await host.advance(0);
	assert.equal(host.registerOptional.mock.callCount(), 1);
	assert.equal(host.run.mock.callCount(), 1);
	optional.resolve();
});

test('a rejected optional registration retries independently', async (t) => {
	const host = fixture(t);
	host.registerOptional.mock.mockImplementationOnce(async () => {
		throw new Error('Optional registration failed');
	});
	host.start();
	await host.advance(0);
	await host.advance(0);
	assert.equal(host.registerOptional.mock.callCount(), 1);
	assert.equal(host.run.mock.callCount(), 1);
	assert.equal(host.toast.mock.callCount(), 0);
	await host.advance(RETRY - 1);
	assert.equal(host.registerOptional.mock.callCount(), 1);
	await host.advance(1);
	assert.equal(host.registerOptional.mock.callCount(), 2);
});

test('a blocked due run retries without advancing the local day or repeating its toast', async (t) => {
	const host = fixture(t);
	const blocked = result('blocked', 'The destination is missing.');
	host.run.mock.mockImplementationOnce(async () => blocked, 0);
	host.run.mock.mockImplementationOnce(async () => blocked, 1);
	host.run.mock.mockImplementation(async () => {
		await markDay(host.plugin, dayKey(new Date()));
		return result('empty', 'Nothing to roll over.');
	});
	host.start();
	await host.advance(0);
	assert.equal(await readLastDay(host.plugin), undefined);
	await host.advance(RETRY - 1);
	assert.equal(host.run.mock.callCount(), 1);
	await host.advance(1);
	assert.equal(host.run.mock.callCount(), 2);
	assert.equal(host.toast.mock.callCount(), 1);
	assert.equal(await readLastDay(host.plugin), undefined);
	await host.advance(RETRY);
	assert.equal(host.run.mock.callCount(), 3);
	assert.equal(await readLastDay(host.plugin), '2026-04-06');
	host.win.dispatchEvent(new Event('online'));
	await host.advance(250);
	assert.equal(host.run.mock.callCount(), 3);
});

test('timed scheduling wakes shortly after the configured local time', async (t) => {
	const host = fixture(t, new Date(2026, 3, 6, 22, 59, 58));
	host.settings.set('rollover-schedule', 'at-time');
	host.settings.set('autoRollover', '23:00');
	host.start();
	await host.advance(0);
	await host.advance(2_099);
	assert.equal(host.run.mock.callCount(), 0);
	await host.advance(1);
	assert.equal(host.run.mock.callCount(), 1);
});

test('a finished engine call cannot post a problem after the scheduler stops', async (t) => {
	const host = fixture(t);
	const run = deferred<RunResult>();
	host.run.mock.mockImplementation(() => run.promise);
	const scheduler = host.start();
	await host.advance(0);
	assert.equal(host.run.mock.callCount(), 1);
	scheduler.stop();
	run.resolve(result('blocked', 'The destination is missing.'));
	await host.advance(RETRY);
	assert.equal(host.run.mock.callCount(), 1);
	assert.equal(host.toast.mock.callCount(), 0);
});
