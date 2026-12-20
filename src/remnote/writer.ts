import type { ReactRNPlugin } from '@remnote/plugin-sdk';
import { scopedKey } from './host';

type Claim = { id: string; expires: number };
const DURATION_MS = 60_000;

// Synced storage is not a distributed lock. Check a short-lived claim before
// writing and re-read the destination as well. A missing release after a crash
// cannot block the next day's rollover.
export async function claimWriter(plugin: ReactRNPlugin, clock: () => Date) {
	const key = await scopedKey(plugin, 'rollover.writer.v2');
	const read = () => plugin.storage.getSynced<Claim>(key);
	const previous = await read();
	const now = clock().getTime();
	// A second client can run a little behind the first. Give an ordinary
	// clock offset room without letting a broken clock block writes forever.
	if (previous && previous.expires > now && previous.expires <= now + 3 * DURATION_MS) return;
	const id = [now, ...crypto.getRandomValues(new Uint32Array(2))].join('-');
	const renew = () =>
		plugin.storage.setSynced(key, { id, expires: clock().getTime() + DURATION_MS });
	await renew();
	// Allow other tabs that read the same initial value to publish their claim.
	const owns = async () => (await read())?.id === id;
	if (!(await owns())) return;
	return {
		async check() {
			const current = await read();
			if (current?.id !== id || current.expires <= clock().getTime()) return false;
			if (current.expires - clock().getTime() < DURATION_MS / 2) {
				await renew();
				return owns();
			}
			return true;
		},
		async release() {
			if (await owns()) await plugin.storage.setSynced(key, null);
		},
	};
}
