import type { PluginRem, ReactRNPlugin } from '@remnote/plugin-sdk';
import { dayKey, validDay } from '../core/calendar';
import type { Engine } from '../engine';
import { dismissKept, loadLabs, setReminder } from '../labs';
import type { PopupContext, Request, Response } from '../messages';
import { isPortal, remTitle, scopedKey } from './host';
import { DESTINATION_KEY, readPreferences, USE_DESTINATION } from './settings';
import { cleanup } from './writes';

export const REVIEW_WIDGET = 'review';

async function openDocumentId(plugin: ReactRNPlugin) {
	const pane = await plugin.window.getFocusedPaneId();
	return plugin.window.getOpenPaneRemId(pane);
}

async function findDocument(plugin: ReactRNPlugin, id: string | undefined) {
	const rem = id ? await plugin.rem.findOne(id) : undefined;
	if (rem && !(await isPortal(rem)) && (await rem.isDocument())) return rem;
}

interface CommandTarget {
	id: string | undefined;
	knowledgeBaseKey: string;
}

async function captureTarget(
	plugin: ReactRNPlugin,
	targetId: Promise<string | undefined>
): Promise<CommandTarget> {
	const [id, knowledgeBaseKey] = await Promise.all([
		targetId,
		scopedKey(plugin, DESTINATION_KEY),
	]);
	return { id, knowledgeBaseKey };
}

function captureFocusedTarget(plugin: ReactRNPlugin) {
	return captureTarget(
		plugin,
		plugin.focus.getFocusedRem().then((rem) => rem?._id)
	);
}

function verifyKnowledgeBase(current: string, expected: string) {
	if (current !== expected) throw new Error('The knowledge base changed. Run the command again.');
}

async function verifyTargetScope(plugin: ReactRNPlugin, target: CommandTarget) {
	verifyKnowledgeBase(await scopedKey(plugin, DESTINATION_KEY), target.knowledgeBaseKey);
}

async function setDestination(plugin: ReactRNPlugin, target?: CommandTarget) {
	const key = await scopedKey(plugin, DESTINATION_KEY);
	if (target) verifyKnowledgeBase(key, target.knowledgeBaseKey);
	await plugin.storage.setSynced(key, target?.id ?? null);
}

async function tagSource(
	plugin: ReactRNPlugin,
	target: CommandTarget,
	code: 'doNotRollover' | 'omniRollover',
	add: boolean
) {
	await verifyTargetScope(plugin, target);
	const rem = target.id ? await plugin.rem.findOne(target.id) : undefined;
	if (!rem || (await isPortal(rem))) throw new Error('Focus a task or an outline first.');
	if ((await rem.hasPowerup(code)) !== add) {
		if (add) {
			await verifyTargetScope(plugin, target);
			await rem.addPowerup(code);
		} else {
			// These two powerups have no slots. Removing their tag uses Modify
			// permission and leaves the task itself untouched.
			const tag = await plugin.powerup.getPowerupByCode(code);
			if (!tag) throw new Error('Rollover could not find the tag. Try again after sync.');
			await verifyTargetScope(plugin, target);
			await rem.removeTag(tag._id);
		}
		if ((await rem.hasPowerup(code)) !== add)
			throw new Error('RemNote could not update this tag.');
	}
	const message =
		code === 'omniRollover'
			? add
				? 'Added a rollover source. Use Preview rollover to see its tasks.'
				: 'Removed this rollover source.'
			: add
				? 'This branch will stay out of rollover.'
				: 'Removed the exclusion on this branch.';
	await plugin.app.toast(message);
}

async function requireTask(rem: PluginRem | undefined): Promise<PluginRem> {
	if (!rem || (await rem.getTodoStatus()) !== 'Unfinished') {
		throw new Error('Focus an unfinished todo first.');
	}
	return rem;
}

export function explain(error: unknown) {
	if (error instanceof Error && !error.message.startsWith('Plugin Error:')) return error.message;
	return 'RemNote could not complete the request. Check sync and plugin permissions, then try again.';
}

export async function handleRequest(
	plugin: ReactRNPlugin,
	engine: Engine,
	request: Request
): Promise<Response> {
	const { action, id } = request;
	const response: Response = { type: 'rollover-response', id };
	try {
		switch (action.kind) {
			case 'rollover': {
				let nextUpdate = 0;
				response.result = await engine.run('manual', action.expected, (progress) => {
					if (
						progress.total <= 1 ||
						(performance.now() < nextUpdate && progress.current !== progress.total)
					)
						return;
					nextUpdate = performance.now() + 600;
					// One-way, counts only. A closing popup must not interrupt a run.
					void plugin.messaging
						.broadcast({ type: 'rollover-response', id, progress } satisfies Response)
						.catch(() => {});
				});
				break;
			}
			case 'insert': {
				const count = await engine.insert(action.destinationId, action.tasks);
				await plugin.app.toast(
					count
						? `Added ${count} upcoming ${count === 1 ? 'task' : 'tasks'}.`
						: 'The upcoming view is up to date.'
				);
				return { ...response, close: true };
			}
			case 'remind':
				await engine.exclusive(async () => {
					if (!(await readPreferences(plugin)).labs.reminders)
						throw new Error('Enable Remind me on… in plugin settings first.');
					if (
						action.day !== null &&
						(!validDay(action.day) || action.day < dayKey(new Date()))
					)
						throw new Error('Choose today or a later date.');
					await setReminder(plugin, action.id, action.day);
				});
				await plugin.app.toast(
					action.day ? `Reminder saved for ${action.day}.` : 'Reminder cleared.'
				);
				return { ...response, close: true };
			case 'dismiss':
				await engine.exclusive(async () => {
					if (!(await readPreferences(plugin)).labs.keep)
						throw new Error('Keep until done is off.');
					await dismissKept(plugin, action.id);
				});
				break;
			case 'reset':
				await engine.exclusive(() => setDestination(plugin));
				break;
			case 'preview':
				break;
			default:
				throw new Error('Close and reopen the preview to continue.');
		}
		response.review = await engine.preview();
	} catch (error) {
		response.error = explain(error);
	}
	return response;
}

export async function registerCommands(plugin: ReactRNPlugin, engine: Engine) {
	type Command = Parameters<typeof plugin.app.registerCommand>[0];
	const registered = new Set<string>();
	const command = async (item: Command & { action: () => Promise<void> }) => {
		if (registered.has(item.id)) return;
		registered.add(item.id);
		try {
			await plugin.app.registerCommand({
				...item,
				action: async () => {
					try {
						await item.action();
					} catch (error) {
						await plugin.app.toast(explain(error));
					}
				},
			});
		} catch (error) {
			registered.delete(item.id);
			throw error;
		}
	};

	async function open(initialPage: PopupContext['initialPage'] = 'preview') {
		const target = initialPage === 'reminder' ? await captureFocusedTarget(plugin) : undefined;
		const context: PopupContext = { initialPage };
		const prefs = await readPreferences(plugin);
		if (target) {
			if (!prefs.labs.reminders)
				throw new Error('Enable Remind me on… in plugin settings first.');
			await verifyTargetScope(plugin, target);
			const rem = await requireTask(
				target.id ? await plugin.rem.findOne(target.id) : undefined
			);
			const state = await loadLabs(plugin, prefs);
			context.reminder = {
				id: rem._id,
				title: await remTitle(plugin, rem),
				day: state.reminders[rem._id],
			};
		}
		if (prefs.labs.upcoming) {
			// Search, flashcards and some side panes have no open document.
			// Only the optional insertion target depends on this lookup.
			try {
				const doc = await findDocument(plugin, await openDocumentId(plugin));
				if (doc) context.insertTarget = { id: doc._id, title: await remTitle(plugin, doc) };
			} catch {
				// The preview remains available in a pane the SDK cannot resolve.
			}
		}
		if (target) await verifyTargetScope(plugin, target);
		await plugin.widget.openPopup(REVIEW_WIDGET, context, true);
	}

	async function manual() {
		const result = await engine.run('manual');
		if (result) await plugin.app.toast(result.message);
	}

	await command({
		id: 'preview-rollover',
		name: 'Preview rollover',
		quickCode: 'preview rollover',
		keywords: 'todos, daily, rollover, preview, status, diagnostics',
		description: 'Check tasks, skipped items and the destination before rolling over.',
		action: () => open(),
	});
	await command({
		id: 'rollover-todos',
		name: 'Rollover Unfinished Todos',
		quickCode: 'rollover',
		keyboardShortcut: 'ctrl+shift+alt+o',
		keywords: 'rollover, todos, unfinished, run now',
		description: 'Roll over now using your saved settings.',
		action: manual,
	});
	for (const [id, name, quickCode, code, add] of [
		['omni-rollover', 'Omni Rollover', 'or', 'omniRollover', true],
		['remove-omni-rollover', 'Remove Omni Rollover', 'ror', 'omniRollover', false],
		['do-not-rollover', 'Do Not Rollover Rem', 'dnr', 'doNotRollover', true],
		['allow-rollover', 'Remove rollover exclusion', 'allow rollover', 'doNotRollover', false],
	] as const) {
		await command({
			id,
			name,
			quickCode,
			keywords: 'task, project, rollover, source, exclude',
			description:
				code === 'omniRollover'
					? add
						? 'Include this task or outline as a live source.'
						: 'Stop including this task or outline as an Omni source.'
					: add
						? 'Exclude this Rem and all its children.'
						: 'Allow this branch to roll over again.',
			action: async () => {
				const target = await captureFocusedTarget(plugin);
				await engine.exclusive(() => tagSource(plugin, target, code, add));
			},
		});
	}
	await command({
		id: 'set-rollover-destination',
		name: 'Use this document as rollover destination',
		description: 'Send future rollovers to the open document.',
		quickCode: 'rollover here',
		action: async () => {
			const target = await captureTarget(plugin, openDocumentId(plugin));
			await engine.exclusive(async () => {
				await verifyTargetScope(plugin, target);
				const doc = await findDocument(plugin, target.id);
				if (!doc) throw new Error('Open a document to use as your rollover destination.');
				if (await doc.hasPowerup('doNotRollover'))
					throw new Error('Remove the rollover exclusion on this document first.');
				await setDestination(plugin, target);
				const useDestination = await plugin.settings.getSetting<boolean>(USE_DESTINATION);
				await plugin.app.toast(
					useDestination === false
						? 'Document saved. Turn on “Use saved destination” in Plugin Settings to switch from Today.'
						: `Rollover destination set to ${await remTitle(plugin, doc)}.`
				);
			});
		},
	});
	await command({
		id: 'reset-rollover-destination',
		name: 'Reset rollover destination to Today',
		action: () =>
			engine.exclusive(async () => {
				await setDestination(plugin);
				await plugin.app.toast('Rollover will use Today’s Note.');
			}),
	});
	await command({
		id: 'cleanup-rolled-over-rems',
		name: 'Cleanup Rolled Over Rems',
		quickCode: 'cleanup',
		description: 'Remove only verified empty Move containers from this device.',
		action: () =>
			engine.exclusive(async () => {
				const count = await cleanup(plugin);
				await plugin.app.toast(
					count
						? `Removed ${count} empty rollover groups.`
						: 'No empty groups were safe to remove.'
				);
			}),
	});

	// The published SDK lacks unregisterCommand. Register only while enabled
	// and check again on execution in case a Lab was disabled in this session.
	async function registerOptional() {
		const { labs, debug } = await readPreferences(plugin);
		if (labs.reminders)
			await command({
				id: 'rollover-reminder',
				name: 'Remind me on…',
				quickCode: 'remind me',
				description: 'Choose when this todo should return to rollover.',
				action: () => open('reminder'),
			});
		if (labs.upcoming)
			await command({
				id: 'rollover-upcoming',
				name: 'Preview upcoming tasks',
				quickCode: 'upcoming',
				description: 'Review the next seven days and insert a live view.',
				action: () => open('upcoming'),
			});
		if (labs.keep)
			await command({
				id: 'rollover-dismiss-kept',
				name: 'Stop keeping this task after the lookback',
				action: async () => {
					const target = await captureFocusedTarget(plugin);
					await engine.exclusive(async () => {
						await verifyTargetScope(plugin, target);
						const prefs = await readPreferences(plugin);
						if (!prefs.labs.keep) throw new Error('Keep until done is off.');
						const rem = await requireTask(
							target.id ? await plugin.rem.findOne(target.id) : undefined
						);
						if (!(await loadLabs(plugin, prefs)).kept.includes(rem._id))
							throw new Error('This task is not on the kept list.');
						await verifyTargetScope(plugin, target);
						await dismissKept(plugin, rem._id);
						await plugin.app.toast('This task will follow the normal lookback.');
					});
				},
			});
		if (!debug) return;
		const whenDebug = (run: () => Promise<void>) => async () => {
			if ((await readPreferences(plugin)).debug) await run();
			else await plugin.app.toast('Debug mode is off.');
		};
		await command({
			id: 'log-values',
			name: 'Rollover diagnostics',
			quickCode: 'debug log',
			action: whenDebug(() => open('diagnostics')),
		});
		await command({
			id: 'debug-auto-rollover',
			name: 'Debug Auto Rollover',
			quickCode: 'debug',
			description: 'Run now without changing the saved automatic schedule.',
			keyboardShortcut: 'ctrl+shift+alt+d',
			action: whenDebug(manual),
		});
		await command({
			id: 'bump-auto-rollover',
			name: 'Bump Auto Rollover',
			quickCode: 'debug bump',
			action: whenDebug(async () => {
				const result = await engine.run('auto');
				await plugin.app.toast(result?.message ?? 'No automatic rollover is due.');
			}),
		});
		await command({
			id: 'view-omni-rollover-powerup',
			name: 'View Omni Rollover Rem',
			quickCode: 'debug view',
			action: whenDebug(async () => {
				const tag = await plugin.powerup.getPowerupByCode('omniRollover');
				if (tag) await plugin.window.openRem(tag);
			}),
		});
	}
	return { open, registerOptional };
}
