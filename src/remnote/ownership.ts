import type { PluginRem as Rem, ReactRNPlugin, RichTextInterface } from '@remnote/plugin-sdk';

export const ROLLED_CODE = 'rolled';
export const CONTAINER_SLOT = 'rolloverContainerV2';

export interface ContainerRoute {
	role: 'section' | 'source' | 'portal' | 'move-wrapper';
	destinationId: string;
	parentId: string;
	sourceId?: string;
	originalId?: string;
}

export interface ContainerOwnership extends ContainerRoute {
	version: 2;
	id: string;
}

const roles = new Set<ContainerRoute['role']>(['section', 'source', 'portal', 'move-wrapper']);

export async function readContainer(
	_plugin: ReactRNPlugin,
	rem: Rem
): Promise<ContainerOwnership | undefined> {
	const value = await rem.getPowerupPropertyAsRichText(ROLLED_CODE, CONTAINER_SLOT);
	if (value?.length !== 1) return;
	const element = value[0];
	const encoded =
		typeof element === 'string' ? element : element.i === 'm' ? element.text : undefined;
	if (!encoded) return;

	try {
		const data = JSON.parse(encoded) as Partial<ContainerOwnership> | null;
		if (
			data?.version !== 2 ||
			data.id !== rem._id ||
			!data.role ||
			!roles.has(data.role) ||
			typeof data.destinationId !== 'string' ||
			typeof data.parentId !== 'string' ||
			(data.sourceId !== undefined && typeof data.sourceId !== 'string') ||
			(data.originalId !== undefined && typeof data.originalId !== 'string')
		)
			return;
		return data as ContainerOwnership;
	} catch {
		// An earlier release or user-authored value cannot establish ownership.
	}
}

export async function markContainer(rem: Rem, route: ContainerRoute): Promise<void> {
	const ownership: ContainerOwnership = { ...route, version: 2, id: rem._id };
	await rem.setPowerupProperty(ROLLED_CODE, CONTAINER_SLOT, [JSON.stringify(ownership)]);
}

export function matchesRoute(
	rem: Rem,
	ownership: ContainerOwnership,
	route: ContainerRoute
): boolean {
	return (
		rem.parent === route.parentId &&
		ownership.role === route.role &&
		ownership.parentId === route.parentId &&
		ownership.destinationId === route.destinationId &&
		ownership.sourceId === route.sourceId &&
		ownership.originalId === route.originalId
	);
}

export function containerText(route: ContainerRoute): RichTextInterface {
	if (route.role === 'section') return ['Rolled over'];
	if (route.originalId) return [{ i: 'q', _id: route.originalId }];
	return [];
}
