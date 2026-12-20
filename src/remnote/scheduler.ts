import type { ReactRNPlugin } from '@remnote/plugin-sdk';
import { isDue, readLastDay } from '../core/schedule';
import type { Engine } from '../engine';
import { readPreferences } from './settings';

// Wake on activation, resume, schedule edits and local time boundaries. Only
// due checks enter the engine and request a fresh sync. A retry never advances
// the saved run date until the run is complete.
export function startScheduler(
	plugin: ReactRNPlugin,
	engine: Engine,
	registerOptional: () => Promise<void>
) {
	let timer: number | undefined;
	let optionalTimer: number | undefined;
	let stopped = false;
	let pending = false;
	let rerun = false;
	let synced = false;
	let optionalPending = false;
	let optionalDirty = true;
	let lastProblem = '';
	const retry = 5 * 60_000;

	function schedule(delay: number) {
		window.clearTimeout(timer);
		if (!stopped) timer = window.setTimeout(check, delay);
	}
	function wakeCheck(delay: number) {
		if (stopped) return;
		if (pending) rerun = true;
		else schedule(delay);
	}
	function scheduleOptional(delay: number) {
		window.clearTimeout(optionalTimer);
		if (synced && !stopped && !optionalPending && optionalDirty) {
			optionalTimer = window.setTimeout(refreshOptional, delay);
		}
	}
	async function refreshOptional() {
		if (stopped) return;
		optionalDirty = false;
		optionalPending = true;
		let delay = 0;
		try {
			await registerOptional();
		} catch {
			optionalDirty = true;
			delay = retry;
		} finally {
			optionalPending = false;
			scheduleOptional(delay);
		}
	}
	function report(message: string) {
		if (stopped || message === lastProblem) return;
		lastProblem = message;
		void plugin.app.toast(message).catch(() => {});
	}
	async function check() {
		if (stopped) return;
		pending = true;
		let delay = retry;
		try {
			if (!synced) {
				await plugin.app.waitForInitialSync();
				if (stopped) return;
				synced = true;
				// A slow or failing optional command must never delay a due run.
				scheduleOptional(0);
			}
			const [prefs, last] = await Promise.all([readPreferences(plugin), readLastDay(plugin)]);
			const now = new Date();
			if (stopped) return;
			if (isDue(prefs, now, last)) {
				const result = await engine.run('auto');
				if (stopped) return;
				if (result && result.outcome !== 'success' && result.outcome !== 'empty') {
					report(result.message);
					return;
				}
			}
			lastProblem = '';
			// A wall-clock check covers DST and time-zone changes, even in a tab
			// that stays open all day. Resume events wake sleeping clients sooner.
			const next = new Date(now);
			next.setHours(24, 0, 0, 0);
			if (prefs.schedule === 'at-time') {
				const [hour, minute, second = 0] = prefs.time.split(':').map(Number);
				const due = new Date(now);
				due.setHours(hour, minute, second, 0);
				if (due > now && due < next) next.setTime(due.getTime());
			}
			delay = Math.max(1000, Math.min(60 * 60_000, next.getTime() - Date.now() + 100));
		} catch {
			report('Rollover is waiting for RemNote. Check sync and plugin permissions.');
		} finally {
			pending = false;
			schedule(rerun ? 250 : delay);
			rerun = false;
		}
	}
	const wake = () => {
		if (document.visibilityState !== 'hidden') wakeCheck(250);
	};
	document.addEventListener('visibilitychange', wake);
	window.addEventListener('online', wake);
	window.addEventListener('pageshow', wake);
	schedule(0);
	return {
		settingsChanged() {
			optionalDirty = true;
			scheduleOptional(350);
			wakeCheck(350);
		},
		stop() {
			if (stopped) return;
			stopped = true;
			window.clearTimeout(timer);
			window.clearTimeout(optionalTimer);
			document.removeEventListener('visibilitychange', wake);
			window.removeEventListener('online', wake);
			window.removeEventListener('pageshow', wake);
		},
	};
}
