import type { ReactRNPlugin } from '@remnote/plugin-sdk';
import { DEFAULT_TIME, normalizeTime, readLegacyDay, TIME_PATTERN } from '../core/schedule';
import type { Preferences } from '../domain';
import { scopedKey } from './host';

export const DESTINATION_KEY = 'rollover.destination.v2';
export const USE_DESTINATION = 'use-saved-destination';

const DEFAULT_LOOKBACK = 7;

export async function registerSettings(plugin: ReactRNPlugin): Promise<void> {
	await plugin.settings.registerDropdownSetting({
		id: 'rollover-schedule',
		title: 'Automatic rollover schedule',
		description:
			'Default keeps your saved time on upgrade. New installs run on the first synced use each day.',
		defaultValue: 'saved',
		options: [
			{ key: 'saved', label: 'Default', value: 'saved' },
			{ key: 'first-use', label: 'First synced use', value: 'first-use' },
			{ key: 'at-time', label: 'At a local time', value: 'at-time' },
		],
	});
	await plugin.settings.registerStringSetting({
		id: 'autoRollover',
		title: 'Daily rollover time',
		description:
			'For a timed schedule, enter a local time such as 08:30. A blank time uses 23:00.',
		// Blank lets saved values, including an explicitly saved 23:00, survive migration.
		defaultValue: '',
		validators: [{ type: 'regex', arg: `^(?:${TIME_PATTERN})?$` }],
	});
	await plugin.settings.registerBooleanSetting({
		id: 'disable-auto-rollover',
		title: 'Manual only',
		description:
			'Turn off automatic rollover. You can still roll over tasks from the command menu.',
		defaultValue: false,
	});
	await plugin.settings.registerNumberSetting({
		id: 'dateLimit',
		title: 'Daily Doc lookback',
		description: 'Check this many days before today. Set to 0 to skip daily notes.',
		defaultValue: DEFAULT_LOOKBACK,
	});
	await plugin.settings.registerBooleanSetting({
		id: 'include-daily-docs',
		title: 'Include Daily Docs',
		description: 'Include unfinished tasks from daily notes. Omni sources are always checked.',
		defaultValue: true,
	});
	await plugin.settings.registerBooleanSetting({
		id: USE_DESTINATION,
		title: 'Use saved destination',
		description:
			'Save a document with “Use this document as rollover destination”. Without one, or when off, rollover uses Today.',
		defaultValue: true,
	});
	await plugin.settings.registerBooleanSetting({
		id: 'portal-mode',
		title: 'Use live portals for Daily Docs',
		description:
			'Portals link to the original tasks. Turn off to move eligible Daily Doc tasks. Omni tasks always use portals.',
		defaultValue: true,
	});
	await plugin.settings.registerBooleanSetting({
		id: 'group-portals',
		title: 'Group tasks by source',
		description: 'Show source links under Rolled over. Turn off for a compact list.',
		defaultValue: true,
	});
	await plugin.settings.registerBooleanSetting({
		id: 'labs-reminders',
		title: 'Labs · Remind me on…',
		description: 'Use “Remind me on…” on a todo to defer it until a date you choose.',
		defaultValue: false,
	});
	await plugin.settings.registerBooleanSetting({
		id: 'labs-upcoming',
		title: 'Labs · Upcoming',
		description:
			'Open Upcoming in “Preview rollover” to see the next seven days or insert a live view.',
		defaultValue: false,
	});
	await plugin.settings.registerBooleanSetting({
		id: 'labs-keep',
		title: 'Labs · Keep until done',
		description:
			'Keep rolling over open tasks beyond the lookback. Dismiss them from Preview rollover.',
		defaultValue: false,
	});
	await plugin.settings.registerBooleanSetting({
		id: 'debug-mode',
		title: 'Debug mode',
		description:
			'Add troubleshooting commands. Diagnostics are always available in Preview rollover.',
		defaultValue: false,
	});
}

export async function readPreferences(plugin: ReactRNPlugin): Promise<Preferences> {
	const destinationKey = await scopedKey(plugin, DESTINATION_KEY);
	const [
		selectedSchedule,
		configuredTime,
		manualOnly,
		lookback,
		includeDaily,
		useDestination,
		portalMode,
		groupBySource,
		reminders,
		upcoming,
		keep,
		debug,
		destination,
	] = await Promise.all([
		plugin.settings.getSetting<unknown>('rollover-schedule'),
		plugin.settings.getSetting<unknown>('autoRollover'),
		plugin.settings.getSetting<unknown>('disable-auto-rollover'),
		plugin.settings.getSetting<unknown>('dateLimit'),
		plugin.settings.getSetting<unknown>('include-daily-docs'),
		plugin.settings.getSetting<unknown>(USE_DESTINATION),
		plugin.settings.getSetting<unknown>('portal-mode'),
		plugin.settings.getSetting<unknown>('group-portals'),
		plugin.settings.getSetting<unknown>('labs-reminders'),
		plugin.settings.getSetting<unknown>('labs-upcoming'),
		plugin.settings.getSetting<unknown>('labs-keep'),
		plugin.settings.getSetting<unknown>('debug-mode'),
		plugin.storage.getSynced(destinationKey),
	]);

	const savedTime = normalizeTime(configuredTime);
	let schedule: Preferences['schedule'];
	if (manualOnly === true || selectedSchedule === 'manual') {
		schedule = 'manual';
	} else if (selectedSchedule === 'at-time' || selectedSchedule === 'first-use') {
		schedule = selectedSchedule;
	} else {
		// The SDK exposes registered defaults, so an untouched install with no saved
		// time or legacy run record uses the new first-use schedule.
		schedule = savedTime || (await readLegacyDay(plugin)) ? 'at-time' : 'first-use';
	}

	return {
		schedule,
		time: savedTime ?? DEFAULT_TIME,
		lookback:
			typeof lookback === 'number' && Number.isSafeInteger(Math.floor(lookback))
				? Math.max(0, Math.floor(lookback))
				: DEFAULT_LOOKBACK,
		includeDaily: includeDaily !== false,
		portalMode: portalMode !== false,
		groupBySource: groupBySource !== false,
		destinationId:
			(useDestination !== false && typeof destination === 'string' && destination.trim()) ||
			undefined,
		debug: debug === true,
		labs: {
			reminders: reminders === true,
			upcoming: upcoming === true,
			keep: keep === true,
		},
	};
}
