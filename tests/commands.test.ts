import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine } from '../src/engine';
import { loadLabs } from '../src/labs';
import { registerCommands } from '../src/remnote/commands';
import { registerPowerups, scopedKey } from '../src/remnote/host';
import { DESTINATION_KEY, readPreferences, registerSettings } from '../src/remnote/settings';
import { FakeHost } from './fakeHost';

async function fixture() {
	const now = () => new Date(2026, 11, 20, 9, 30);
	const host = new FakeHost(now);
	await registerPowerups(host.plugin);
	await registerSettings(host.plugin);
	host.setSetting('labs-keep', true);
	host.setSetting('labs-reminders', true);
	host.setSetting('labs-upcoming', true);
	const engine = createEngine(host.plugin, now);
	const registered = await registerCommands(host.plugin, engine);
	await registered.registerOptional();
	return host;
}

async function invoke(host: FakeHost, command: string) {
	const action = host.commands.get(command)?.action;
	assert.ok(typeof action === 'function', `Expected registered command ${command}`);
	await action();
}

async function whileSyncWaits(host: FakeHost, command: string, change: () => void | Promise<void>) {
	const existing = host.operations.length;
	const release = host.blockInitialSync();
	const pending = invoke(host, command);
	try {
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.ok(
			host.operations.slice(existing).some(({ method }) => method === 'waitForInitialSync')
		);
		await change();
	} finally {
		release();
		await pending;
	}
}

test('tagging and untagging act on the original Rem after focus changes during sync', async (t) => {
	const cases = [
		['omni-rollover', 'omniRollover', true],
		['remove-omni-rollover', 'omniRollover', false],
		['do-not-rollover', 'doNotRollover', true],
		['allow-rollover', 'doNotRollover', false],
	] as const;
	for (const [command, tag, add] of cases) {
		await t.test(command, async () => {
			const host = await fixture();
			const tags = add ? [] : [tag];
			const original = host.addRem('Original task', { tags, todo: 'Unfinished' });
			const current = host.addRem('Later focused task', { tags, todo: 'Unfinished' });
			host.focusedRem = original;
			await whileSyncWaits(host, command, () => {
				host.focusedRem = current;
			});
			assert.equal(await original.hasPowerup(tag), add);
			assert.equal(await current.hasPowerup(tag), !add);
		});
	}
});

test('a removed target is never replaced with the newly focused Rem', async () => {
	const host = await fixture();
	const original = host.addRem('Task that will disappear');
	const current = host.addRem('Later focused task');
	host.focusedRem = original;
	await whileSyncWaits(host, 'omni-rollover', async () => {
		await original.remove();
		host.focusedRem = current;
	});
	assert.equal(await current.hasPowerup('omniRollover'), false);
	assert.match(host.toasts.at(-1) ?? '', /Focus a task or an outline/);
});

test('saves the original document after changing panes and revalidates it after sync', async () => {
	const host = await fixture();
	const original = host.addRem('Project agenda', { document: true });
	const current = host.addRem('Meeting notes', { document: true });
	const key = await scopedKey(host.plugin, DESTINATION_KEY);
	host.openRem = original;
	await whileSyncWaits(host, 'set-rollover-destination', () => {
		host.openRem = current;
	});
	assert.equal(await host.plugin.storage.getSynced(key), original._id);

	await whileSyncWaits(host, 'set-rollover-destination', async () => {
		await current.setIsDocument(false);
		host.openRem = original;
	});
	assert.equal(await host.plugin.storage.getSynced(key), original._id);
	assert.match(host.toasts.at(-1) ?? '', /Open a document/);
});

test('dismisses the original kept task after focus changes during sync', async () => {
	const host = await fixture();
	const first = host.addRem('Earlier task', { todo: 'Unfinished', tags: ['omniRollover'] });
	const second = host.addRem('Later task', { todo: 'Unfinished', tags: ['omniRollover'] });
	await invoke(host, 'rollover-todos');
	const prefs = await readPreferences(host.plugin);
	assert.deepEqual((await loadLabs(host.plugin, prefs)).kept, [first._id, second._id]);
	host.focusedRem = first;
	await whileSyncWaits(host, 'rollover-dismiss-kept', () => {
		host.focusedRem = second;
	});
	const state = await loadLabs(host.plugin, prefs);
	assert.deepEqual(state.kept, [second._id]);
	assert.deepEqual(state.dismissed, [first._id]);
});

test('rejects queued mutations when the knowledge base changes', async () => {
	const host = await fixture();
	const original = host.addRem('Pinned task', { todo: 'Unfinished' });
	const doc = host.addRem('Pinned document', { document: true });
	const otherTag = await host.plugin.rem.findOne(host.addRem('Other knowledge base Omni')._id);
	assert.ok(otherTag);
	const originalLookup = host.plugin.powerup.getPowerupByCode;
	const originalKey = await scopedKey(host.plugin, DESTINATION_KEY);
	let switched = false;
	host.plugin.powerup.getPowerupByCode = async (code) =>
		switched && code === 'omniRollover' ? otherTag : originalLookup(code);

	host.focusedRem = original;
	await whileSyncWaits(host, 'omni-rollover', () => {
		switched = true;
	});
	assert.equal(await original.hasPowerup('omniRollover'), false);
	assert.match(host.toasts.at(-1) ?? '', /knowledge base changed/i);

	const otherKey = await scopedKey(host.plugin, DESTINATION_KEY);
	switched = false;
	host.openRem = doc;
	await whileSyncWaits(host, 'set-rollover-destination', () => {
		switched = true;
	});
	assert.equal(await host.plugin.storage.getSynced(originalKey), undefined);
	assert.equal(await host.plugin.storage.getSynced(otherKey), undefined);
	assert.match(host.toasts.at(-1) ?? '', /knowledge base changed/i);
});

test('reminder uses the original todo while settings load, even if the pane is unavailable', async () => {
	const host = await fixture();
	const original = host.addRem('Original todo', { todo: 'Unfinished' });
	const current = host.addRem('Later todo', { todo: 'Unfinished' });
	host.focusedRem = original;
	host.plugin.window.getFocusedPaneId = async () => {
		throw new Error('Search has no focused pane');
	};
	const getSetting = host.plugin.settings.getSetting;
	let release!: () => void;
	const settingsPending = new Promise<void>((resolve) => {
		release = resolve;
	});
	host.plugin.settings.getSetting = async <T>(id: string) => {
		if (id === 'labs-reminders') await settingsPending;
		return getSetting<T>(id);
	};

	const pending = invoke(host, 'rollover-reminder');
	try {
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.equal(host.popup, undefined);
		host.focusedRem = current;
	} finally {
		release();
		await pending;
	}
	assert.deepEqual(host.popup, {
		name: 'review',
		data: {
			initialPage: 'reminder',
			reminder: { id: original._id, title: 'Original todo', day: undefined },
		},
	});
});

test('Upcoming opens without an insertion target when the focused pane lookup fails', async () => {
	const host = await fixture();
	host.plugin.window.getOpenPaneRemId = async () => {
		throw new Error('No document in pane');
	};
	await invoke(host, 'rollover-upcoming');
	assert.deepEqual(host.popup, { name: 'review', data: { initialPage: 'upcoming' } });
	assert.deepEqual(host.toasts, []);
});
