import type { BuiltInPowerupCodes, PluginRem, ReactRNPlugin, RemType } from '@remnote/plugin-sdk';

// Keep the domain and host helpers importable without a browser.
export const DAILY_CODE: 'd' = 'd' satisfies `${BuiltInPowerupCodes.DailyDocument}`;
const PORTAL: RemType.PORTAL = 6;

export async function isPortal(rem: PluginRem): Promise<boolean> {
	return rem.type === PORTAL;
}

// RemNote adds a search view under a Rem when it first acquires backlinks.
// It's a view onto the parent, not a nested task or an editable portal row.
export function isBacklinkView(rem: PluginRem): boolean {
	if (rem.type !== PORTAL || !rem.parent || rem.text?.length !== 2) return false;
	const [query, reference] = rem.text;
	return (
		query === 'query:' &&
		typeof reference === 'object' &&
		reference.i === 'q' &&
		reference._id === rem.parent
	);
}

export async function remTitle(plugin: ReactRNPlugin, rem: PluginRem): Promise<string> {
	const text = rem.text ?? [];
	const label = text.every((item) => typeof item === 'string')
		? text.join('')
		: await plugin.richText.toString(text);
	return label.replace(/\s+/g, ' ').trim() || 'Untitled';
}

// Synced storage spans the whole account. This registered tag already has a
// synced Rem ID per knowledge base, so we don't need the KnowledgeBaseInfo scope.
export async function scopedKey(plugin: ReactRNPlugin, key: string): Promise<string> {
	const tag = await plugin.powerup.getPowerupByCode('omniRollover');
	if (!tag?._id) throw new Error('Rollover is still loading. Try again after sync.');
	return `${key}:${tag._id}`;
}

export async function registerPowerups(plugin: ReactRNPlugin): Promise<void> {
	const slot = (code: string, name: string) => ({
		code,
		name,
		hidden: true,
		onlyProgrammaticModifying: true,
		dontPublishToSharedArticle: true,
	});
	await plugin.app.registerPowerup({
		code: 'rolled',
		name: 'RO',
		description: 'A section or portal created by Rollover Daily Todos.',
		options: { slots: [slot('rolloverContainerV2', 'Rollover container')] },
	});
	await plugin.app.registerPowerup({
		code: 'doNotRollover',
		name: 'Do Not Rollover',
		description: 'Keep this task or branch out of rollover.',
		options: { slots: [] },
	});
	await plugin.app.registerPowerup({
		code: 'omniRollover',
		name: 'OmniRollover',
		description: 'Bring open tasks from this Rem into rollover as live portals.',
		options: { slots: [] },
	});
	await plugin.app.registerPowerup({
		code: 'rolloverUpcomingV2',
		name: 'Rollover Upcoming',
		description: 'A view inserted by the Upcoming experiment.',
		options: { slots: [slot('upcomingNode', 'Upcoming node')] },
	});
}
