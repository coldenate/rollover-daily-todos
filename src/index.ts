import {
	AppEvents,
	declareIndexPlugin,
	PluginCommandMenuLocation,
	WidgetLocation,
	type ReactRNPlugin,
} from '@remnote/plugin-sdk';
import { createEngine } from './engine';
import type { Request } from './messages';
import { explain, handleRequest, registerCommands, REVIEW_WIDGET } from './remnote/commands';
import { registerPowerups } from './remnote/host';
import { registerSettings, USE_DESTINATION } from './remnote/settings';
import { startScheduler } from './remnote/scheduler';

const sessions = new WeakMap<ReactRNPlugin, () => void>();

async function activate(plugin: ReactRNPlugin) {
	sessions.get(plugin)?.();
	const engine = createEngine(plugin);
	const cleanups: Array<() => void> = [engine.stop];
	let active = true;
	const stop = () => {
		active = false;
		for (const cleanup of cleanups) cleanup();
		sessions.delete(plugin);
	};
	sessions.set(plugin, stop);
	try {
		await registerPowerups(plugin);
		await registerSettings(plugin);
		await plugin.app.registerWidget(REVIEW_WIDGET, WidgetLocation.Popup, {
			dimensions: { width: 'min(520px, 100vw)', height: 'auto' },
		});
		if (!active) return;
		const receive = ({ message }: { message?: Request }) => {
			if (!active || message?.type !== 'rollover-request' || !message.id || !message.action)
				return;
			void handleRequest(plugin, engine, message)
				.then((response) => (active ? plugin.messaging.broadcast(response) : undefined))
				.catch(() => console.warn('Rollover could not return the preview.'));
		};
		plugin.event.addListener(AppEvents.MessageBroadcast, undefined, receive);
		cleanups.push(() =>
			plugin.event.removeListener(AppEvents.MessageBroadcast, undefined, receive)
		);
		const commands = await registerCommands(plugin, engine);
		await plugin.app
			.registerMenuItem({
				id: 'preview-rollover-in-document',
				name: 'Preview rollover',
				location: PluginCommandMenuLocation.DocumentMenu,
				action: async () => {
					try {
						await commands.open();
					} catch (error) {
						await plugin.app.toast(explain(error));
					}
				},
			})
			.catch(() => console.warn('Rollover is available through the command menu only.'));
		if (!active) return;
		const scheduler = startScheduler(plugin, engine, commands.registerOptional);
		cleanups.push(scheduler.stop);
		const changes = [
			'rollover-schedule',
			'disable-auto-rollover',
			'autoRollover',
			USE_DESTINATION,
			'dateLimit',
			'include-daily-docs',
			'group-portals',
			'portal-mode',
			'labs-reminders',
			'labs-upcoming',
			'labs-keep',
			'debug-mode',
		];
		const settingsChanged = () => {
			engine.settingsChanged();
			scheduler.settingsChanged();
		};
		for (const id of changes) {
			plugin.event.addListener(AppEvents.SettingChanged, id, settingsChanged);
			cleanups.push(() =>
				plugin.event.removeListener(AppEvents.SettingChanged, id, settingsChanged)
			);
		}
	} catch (error) {
		if (!active) return;
		stop();
		console.warn('Rollover could not start.', error);
		await plugin.app.toast(
			'Rollover could not start. Check plugin permissions and reload RemNote.'
		);
	}
}

declareIndexPlugin(activate, async (plugin) => sessions.get(plugin)?.());
