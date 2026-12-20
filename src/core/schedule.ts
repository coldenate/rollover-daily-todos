import type { ReactRNPlugin } from '@remnote/plugin-sdk';
import type { Preferences } from '../domain';
import { scopedKey } from '../remnote/host';
import { dayKey, shiftDay, validDay } from './calendar';

const LAST_DAY_KEY = 'rollover.last-day.v2';
const LEGACY_KEYS = ['lastAutoRolloverTime', 'lastRolloverTime', 'lastRollover'];

export const DEFAULT_TIME = '23:00';
export const TIME_PATTERN = '([01]?[0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?';
const timePattern = new RegExp(`^${TIME_PATTERN}$`);

export function normalizeTime(value: unknown): string | undefined {
	if (typeof value !== 'string') return;
	const time = value.trim();
	if (!timePattern.test(time)) return;
	return time[1] === ':' ? `0${time}` : time;
}

/**
 * The caller supplies the current local instant after sync. A completed or empty
 * run covers its local calendar day. A timed schedule can catch up before today's
 * time if yesterday was missed, applying to Today and covering Today. With no
 * history, timed scheduling starts at the next configured time.
 */
export function isDue(prefs: Preferences, now: Date, lastSuccessDay?: string): boolean {
	if (prefs.schedule === 'manual') return false;
	const today = dayKey(now);
	const lastDay = lastSuccessDay && validDay(lastSuccessDay) ? lastSuccessDay : undefined;
	if (lastDay && lastDay >= today) return false;
	if (prefs.schedule === 'first-use') return true;
	if (lastDay && lastDay < shiftDay(today, -1)) return true;

	const [hours, minutes, seconds = 0] = (normalizeTime(prefs.time) ?? DEFAULT_TIME)
		.split(':')
		.map(Number);
	const scheduled = new Date(now);
	// Local Date uses the earlier occurrence of a repeated time and advances a
	// skipped time by the DST gap. Due stays true through the repeated hour.
	scheduled.setHours(hours, minutes, seconds, 0);
	return now >= scheduled;
}

export function nextRunLabel(prefs: Preferences, now: Date, lastSuccessDay?: string): string {
	if (prefs.schedule === 'manual') return 'Manual only';
	if (isDue(prefs, now, lastSuccessDay)) return 'On the next synced check';
	const today = dayKey(now);
	const tomorrow = shiftDay(today, 1);
	const nextDay =
		lastSuccessDay && validDay(lastSuccessDay) && lastSuccessDay >= today
			? shiftDay(lastSuccessDay, 1)
			: today;
	const label = nextDay === today ? 'Today' : nextDay === tomorrow ? 'Tomorrow' : nextDay;
	if (prefs.schedule === 'first-use') return `${label} on first synced use`;
	return `${label} at ${normalizeTime(prefs.time) ?? DEFAULT_TIME} (local time)`;
}

function legacyDay(value: unknown): string | undefined {
	if (typeof value === 'string') {
		if (validDay(value)) return value;
		if (!value.includes('T') || !validDay(value.slice(0, 10))) return;
	} else if (typeof value !== 'number' && !(value instanceof Date)) {
		return;
	}
	const date = value instanceof Date ? value : new Date(value);
	if (!Number.isFinite(date.getTime()) || date.getFullYear() < 0 || date.getFullYear() > 9999) {
		return;
	}
	return dayKey(date);
}

export async function readLegacyDay(plugin: ReactRNPlugin): Promise<string | undefined> {
	const values = await Promise.all(LEGACY_KEYS.map((key) => plugin.storage.getSynced(key)));
	const days = values.map(legacyDay).filter((day): day is string => day !== undefined);
	return days.sort().at(-1);
}

export async function readLastDay(plugin: ReactRNPlugin): Promise<string | undefined> {
	const key = await scopedKey(plugin, LAST_DAY_KEY);
	const value = await plugin.storage.getSynced(key);
	if (typeof value === 'string' && validDay(value)) return value;
	return readLegacyDay(plugin);
}

export async function markDay(
	plugin: ReactRNPlugin,
	day: string,
	canWrite?: () => Promise<boolean>
): Promise<void> {
	if (!validDay(day)) throw new RangeError('Expected a local calendar date');
	const key = await scopedKey(plugin, LAST_DAY_KEY);
	const existing = await plugin.storage.getSynced(key);
	if (typeof existing === 'string' && validDay(existing) && existing >= day) return;
	if (canWrite && !(await canWrite())) throw new Error('Rollover was interrupted.');
	await plugin.storage.setSynced(key, day);
}
