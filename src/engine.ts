import type { ReactRNPlugin } from '@remnote/plugin-sdk';
import { dayKey } from './core/calendar';
import { isDue, markDay, nextRunLabel, readLastDay } from './core/schedule';
import type { Applied, Plan, Preferences, Review, RunProgress, RunResult, Task } from './domain';
import { insertUpcoming, KEEP_LIMIT, loadLabs, recordKept } from './labs';
import { discover } from './remnote/discover';
import { scopedKey } from './remnote/host';
import { readPreferences } from './remnote/settings';
import { applyPlan, removeExisting } from './remnote/writes';
import { claimWriter } from './remnote/writer';

const RESULT_KEY = 'rollover.result.v2';

function sameTasks(a: Task[], b: Task[]) {
	return (
		a.length === b.length &&
		a.every((task, i) => {
			const other = b[i];
			return (
				task.id === other.id &&
				task.parentId === other.parentId &&
				task.title === other.title &&
				task.action === other.action &&
				task.source.id === other.source.id &&
				task.source.kind === other.source.kind &&
				task.source.title === other.source.title &&
				task.source.day === other.source.day &&
				task.due === other.due &&
				JSON.stringify(task.path) === JSON.stringify(other.path)
			);
		})
	);
}

function isCurrent(expected: Plan, current: Plan) {
	return (
		expected.day === current.day &&
		expected.destination.kind === current.destination.kind &&
		expected.destination.id === current.destination.id &&
		expected.destination.title === current.destination.title &&
		sameTasks(expected.tasks, current.tasks)
	);
}

function summary(applied: Applied): string {
	const linked = applied.added.length;
	const moved = applied.moved.length;
	const count = (n: number) => `${n} ${n === 1 ? 'task' : 'tasks'}`;
	if (linked && moved) return `Linked ${count(linked)} and moved ${moved}.`;
	if (linked) return `Linked ${count(linked)}.`;
	if (moved) return `Moved ${count(moved)}.`;
	if (applied.skipped.some(({ reason }) => reason === 'already-present')) {
		return 'All eligible tasks are already here.';
	}
	return 'No unfinished tasks to roll over.';
}

// A single queue in the index widget owns all mutations. Other widgets send
// intents here, so a button and a timer cannot both apply the same preview.
export function createEngine(plugin: ReactRNPlugin, now = () => new Date()) {
	let queue = Promise.resolve();
	let stopped = false;
	let settingsRevision = 0;

	async function startRun() {
		const revision = settingsRevision;
		const time = now();
		const day = dayKey(time);
		const key = await scopedKey(plugin, RESULT_KEY);
		const prefs = await readPreferences(plugin);
		// Settings events invalidate a writer immediately without fifteen SDK
		// round trips for each task. Re-read once at the end of a long scan
		// as well, including the synced destination that has no setting event.
		const active = async () =>
			!stopped &&
			revision === settingsRevision &&
			day === dayKey(now()) &&
			key === (await scopedKey(plugin, RESULT_KEY));
		const unchanged = async () =>
			JSON.stringify(prefs) === JSON.stringify(await readPreferences(plugin)) &&
			(await active());
		return { time, day, key, prefs, active, unchanged };
	}
	function exclusive<T>(action: () => Promise<T>): Promise<T> {
		const pending = queue.then(async () => {
			if (stopped) throw new Error('Rollover is inactive.');
			await plugin.app.waitForInitialSync();
			if (stopped) throw new Error('Rollover is inactive.');
			return action();
		});
		queue = pending.then(
			() => undefined,
			() => undefined
		);
		return pending;
	}

	async function inspect(prefs: Preferences, day: string, includeUpcoming: boolean) {
		const labs = await loadLabs(plugin, prefs);
		const { plan: raw, upcoming } = await discover(plugin, prefs, day, labs, includeUpcoming);
		const plan = raw.blocked ? raw : await removeExisting(plugin, raw, prefs);
		const keepAtCapacity =
			prefs.labs.keep && labs.kept.length + labs.dismissed.length >= KEEP_LIMIT;
		return { raw, plan, upcoming, keepAtCapacity };
	}

	async function preview(includeUpcoming = true): Promise<Review> {
		return exclusive(async () => {
			const { time, day, key, prefs, active } = await startRun();
			const [{ plan, upcoming, keepAtCapacity }, lastRun, lastDay] = await Promise.all([
				inspect(prefs, day, includeUpcoming && prefs.labs.upcoming),
				plugin.storage.getLocal<RunResult>(key),
				readLastDay(plugin),
			]);
			if (!(await active()))
				throw new Error(
					'The day, settings or knowledge base changed. Refresh the preview.'
				);
			return {
				plan,
				prefs,
				lastRun,
				keepAtCapacity,
				nextRun: nextRunLabel(prefs, time, lastDay),
				upcoming: includeUpcoming && prefs.labs.upcoming ? upcoming : undefined,
			};
		});
	}

	async function run(
		trigger: 'manual' | 'auto',
		expected?: Plan,
		onProgress?: (progress: RunProgress) => void
	): Promise<RunResult | undefined> {
		return exclusive(async () => {
			const { time, day, key, prefs, active, unchanged } = await startRun();
			if (trigger === 'auto' && !isDue(prefs, time, await readLastDay(plugin))) return;
			const result: RunResult = {
				outcome: 'failed',
				at: time.toISOString(),
				added: 0,
				moved: 0,
				skipped: 0,
				message: 'Rollover could not finish. Check sync and permissions, then try again.',
			};
			let writer: Awaited<ReturnType<typeof claimWriter>>;
			try {
				const { raw, plan } = await inspect(prefs, day, false);
				result.destinationId = plan.destination.id;
				result.skipped = plan.skipped.length;
				if ((expected && !isCurrent(expected, plan)) || !(await unchanged())) {
					return {
						...result,
						outcome: 'blocked',
						message:
							'The tasks, settings or destination changed. Review the refreshed preview before continuing.',
					};
				}
				if (trigger === 'auto' && !isDue(prefs, now(), await readLastDay(plugin))) return;
				if (plan.blocked) {
					result.outcome = 'blocked';
					result.message = plan.blocked;
				} else {
					if (plan.tasks.length) {
						writer = await claimWriter(plugin, now);
						if (!writer)
							return {
								...result,
								outcome: 'blocked',
								message:
									'Another session is rolling over tasks. Refresh in a minute.',
							};
					}
					const canWrite = async () =>
						(await active()) && (!writer || (await writer.check()));
					const applied: Applied = plan.tasks.length
						? await applyPlan(plugin, plan, prefs, canWrite, onProgress)
						: {
								added: [],
								moved: [],
								skipped: plan.skipped,
								errors: [],
								destinationId: plan.destination.id,
							};
					result.added = applied.added.length;
					result.moved = applied.moved.length;
					result.skipped = applied.skipped.length;
					result.destinationId = applied.destinationId;
					const wrote = result.added + result.moved > 0;
					// Use the unfiltered selection so a retried, already-linked task
					// can finish saving its reminder state without another portal.
					if (!(await canWrite())) throw new Error('Rollover was interrupted.');
					await recordKept(plugin, prefs, raw, applied, canWrite);
					// An inaccessible saved Lab ID may remain skipped across runs.
					// Losing access to a selected task during apply is a retryable failure.
					const interrupted = applied.skipped
						.slice(plan.skipped.length)
						.some(({ reason }) => reason === 'changed' || reason === 'unavailable');
					if (applied.errors.length || interrupted) {
						result.outcome = wrote ? 'partial' : 'failed';
						result.message = [
							wrote ? summary(applied) : '',
							applied.errors[0] ?? 'Some tasks changed or became unavailable.',
							'Refresh and retry.',
						]
							.filter(Boolean)
							.join(' ');
					} else {
						if (trigger === 'auto') await markDay(plugin, day, canWrite);
						result.outcome = wrote ? 'success' : 'empty';
						result.message = summary(applied);
					}
				}
			} catch (error) {
				if (result.added || result.moved) {
					result.outcome = 'partial';
					result.message =
						'Tasks were placed but the run could not finish. Refresh and retry.';
				}
				if (prefs.debug) console.warn('Rollover failed', error);
			} finally {
				try {
					await writer?.release();
				} catch (error) {
					if (prefs.debug)
						console.warn('Rollover claim will expire automatically', error);
				}
			}
			// A local diagnostic failure must not replay a successful write.
			try {
				await plugin.storage.setLocal(key, result);
			} catch (error) {
				if (prefs.debug) console.warn('Could not save rollover status', error);
			}
			return result;
		});
	}

	async function insert(destinationId: string, expected: Task[]): Promise<number> {
		return exclusive(async () => {
			const { time, day, prefs, active, unchanged } = await startRun();
			if (!prefs.labs.upcoming) throw new Error('Enable Upcoming in plugin settings first.');
			const { upcoming } = await inspect(prefs, day, true);
			if (!sameTasks(expected, upcoming) || !(await unchanged()))
				throw new Error(
					'Upcoming tasks or settings changed. Refresh and review them again.'
				);
			if (!upcoming.length) return 0;
			const writer = await claimWriter(plugin, now);
			if (!writer)
				throw new Error('Another session is rolling over tasks. Refresh in a minute.');
			try {
				const canWrite = async () => (await active()) && writer.check();
				return await insertUpcoming(plugin, destinationId, upcoming, time, canWrite);
			} finally {
				await writer.release().catch(() => {});
			}
		});
	}

	return {
		preview,
		run,
		insert,
		exclusive,
		settingsChanged: () => {
			settingsRevision++;
		},
		stop: () => {
			stopped = true;
		},
	};
}

export type Engine = ReturnType<typeof createEngine>;
