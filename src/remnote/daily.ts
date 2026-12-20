import type { PluginRem, ReactRNPlugin } from '@remnote/plugin-sdk';
import { dayKey, validDay } from '../core/calendar';
import { DAILY_CODE } from './host';

interface DateEntry {
	updatedAt: number;
	day: string;
}

const DATE_READ_BATCH = 40;
const dateCaches = new WeakMap<
	ReactRNPlugin,
	{ powerupId: string; entries: Map<string, DateEntry> }
>();

function canonicalDay(value: string | undefined) {
	const day = value?.trim();
	return day && validDay(day) ? day : undefined;
}

function timestampDay(value: string | undefined) {
	if (!value?.trim()) return;
	const time = new Date(Number(value) * 1_000);
	const year = time.getFullYear();
	if (year >= 0 && year <= 9999) return dayKey(time);
}

async function richProperty(plugin: ReactRNPlugin, rem: PluginRem, slot: 'Date' | 'Timestamp') {
	const text = await rem.getPowerupPropertyAsRichText(DAILY_CODE, slot);
	if (!text?.length) return;
	return text.every((part) => typeof part === 'string')
		? text.join('')
		: plugin.richText.toString(text);
}

async function fallbackDay(plugin: ReactRNPlugin, rem: PluginRem) {
	return (
		timestampDay(await rem.getPowerupProperty(DAILY_CODE, 'Timestamp')) ??
		canonicalDay(await richProperty(plugin, rem, 'Date')) ??
		timestampDay(await richProperty(plugin, rem, 'Timestamp'))
	);
}

// Apply uses an uncached date. The user may have redated a source or Today
// while the review widget was open or the writer claim was syncing.
export async function readDailyDay(plugin: ReactRNPlugin, rem: PluginRem) {
	return (
		canonicalDay(await rem.getPowerupProperty(DAILY_CODE, 'Date')) ?? fallbackDay(plugin, rem)
	);
}

export function dailyCalendar(
	plugin: ReactRNPlugin,
	powerupId: string | undefined,
	dailyRems: PluginRem[]
) {
	const rems = new Map(dailyRems.map((rem) => [rem._id, rem]));
	const previous = dateCaches.get(plugin);
	const cache =
		powerupId && previous?.powerupId === powerupId
			? previous.entries
			: new Map<string, DateEntry>();
	if (powerupId) dateCaches.set(plugin, { powerupId, entries: cache });
	else dateCaches.delete(plugin);
	for (const id of cache.keys()) {
		if (!rems.has(id)) cache.delete(id);
	}
	async function read(rem: PluginRem): Promise<string | undefined> {
		const revision = rem.updatedAt;
		const versioned = Number.isFinite(revision) && revision > 0;
		const memo = cache.get(rem._id);
		if (versioned && memo?.updatedAt === revision) return memo.day;
		cache.delete(rem._id);
		const date = canonicalDay(await rem.getPowerupProperty(DAILY_CODE, 'Date'));
		if (date) {
			if (versioned) cache.set(rem._id, { updatedAt: revision, day: date });
			return date;
		}
		// Legacy timestamps use the client's time zone. Raw rich text can also
		// depend on another Rem, so neither fallback goes into the cross-run cache.
		return fallbackDay(plugin, rem);
	}

	const pending = new Map<string, Promise<string | undefined>>();
	function get(id: string) {
		const rem = rems.get(id);
		if (!rem) return;
		const found = pending.get(id) ?? read(rem);
		pending.set(id, found);
		return found;
	}
	async function list() {
		const result: Array<{ rem: PluginRem; day?: string }> = [];
		const docs = [...rems.values()];
		for (let start = 0; start < docs.length; start += DATE_READ_BATCH) {
			result.push(
				...(await Promise.all(
					docs.slice(start, start + DATE_READ_BATCH).map(async (rem) => ({
						rem,
						day: await get(rem._id),
					}))
				))
			);
		}
		return result;
	}
	return { get, list, has: (id: string) => rems.has(id) };
}
