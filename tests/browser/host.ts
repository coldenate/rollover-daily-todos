import type { RichTextInterface } from '@remnote/plugin-sdk';
import { dayKey, shiftDay } from '../../src/core/calendar';
import { scopedKey } from '../../src/remnote/host';
import { DESTINATION_KEY } from '../../src/remnote/settings';
import { FakeHost, FakeRem } from '../fakeHost';

const host = new FakeHost();
const pluginOrigin = document.getElementById('host-script')?.dataset.pluginOrigin;
if (!pluginOrigin) throw new Error('Missing plugin origin in test host');
const today = dayKey(new Date());
host.setSetting('disable-auto-rollover', true);
host.setSetting('group-portals', true);
host.setSetting('labs-reminders', true);
host.setSetting('labs-upcoming', true);
host.setSetting('labs-keep', true);
host.setSetting('portal-mode', false);

const yesterday = host.addDailyDoc(shiftDay(today, -1), 'Yesterday');
const annotation = host.addRem('Research notes', { parent: yesterday });
host.addRem('Check captions for the report figures', {
	parent: annotation,
	todo: 'Unfinished',
});
host.addRem('Send the first draft', { parent: yesterday, todo: 'Finished' });
const project = host.addRem('Wetland survey', { document: true, tags: ['omniRollover'] });
const logistics = host.addRem('Field logistics', { parent: project });
const equipment = host.addRem('Reserve the water sampling kit', {
	parent: logistics,
	todo: 'Unfinished',
});
const contact = host.addRem('Confirm the site visit with Maya', {
	parent: project,
	todo: 'Unfinished',
});
host.addRem('Review last year’s invoices', {
	parent: project,
	todo: 'Unfinished',
	tags: ['doNotRollover'],
});
const future = host.addDailyDoc(shiftDay(today, 2), 'Survey day');
host.addRem('Collect samples from the south transect', {
	parent: future,
	todo: 'Unfinished',
});
const agenda = host.addRem('Fieldwork agenda', { document: true });
host.openRem = agenda;
host.focusedRem = equipment;

type Frame = 'index' | 'review';
type Args = Record<string, unknown>;
interface Call {
	isIntendedForRemNoteAPIMain: true;
	methodName: string;
	messageId: number;
	args: Args;
}

const frames = new Map<Frame, HTMLIFrameElement>();
const commands = new Set<string>();
const listeners = new Map<Frame, Set<string>>();
const errors: string[] = [];
let widgetId = 0;
let pendingPortal: Promise<void> | undefined;
let continuePortal: (() => void) | undefined;
let popupContext: object = {};
let restoreFocus: HTMLElement | null = null;

function send(frame: Frame, data: object) {
	frames
		.get(frame)
		?.contentWindow?.postMessage({ ...data, isIntendedForRemNoteAPIPlugin: true }, '*');
}

function event(frame: Frame, eventId: string, args: object, listenerKey?: string) {
	send(frame, { eventId, listenerKey, args });
}

function mount(frame: Frame) {
	const element = document.createElement('iframe');
	element.name = frame;
	element.title = frame === 'index' ? 'Rollover background' : 'Rollover review';
	element.hidden = frame === 'index';
	element.src = `${pluginOrigin}/index.html?widgetName=${frame}&pluginId=rollover-daily-todos`;
	element.sandbox.value =
		'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
	frames.set(frame, element);
	listeners.set(frame, new Set());
	document.body.append(element);
}

function closePopup() {
	frames.get('review')?.remove();
	frames.delete('review');
	listeners.delete('review');
	restoreFocus?.focus();
}

// The published SDK serializes these fields into RemObject snapshots on each read.
function wireValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(wireValue);
	if (!(value instanceof FakeRem)) return value;
	return {
		_id: value._id,
		text: value.text,
		type: value.type,
		parent: value.parent,
		children: value.children,
		u: value.updatedAt,
	};
}

const methods: Record<string, (...args: never[]) => unknown> = {
	'rem.findOne': host.plugin.rem.findOne,
	'rem.findMany': host.plugin.rem.findMany,
	'rem.createRem': host.plugin.rem.createRem,
	'rem.createPortal': host.plugin.rem.createPortal,
	'powerup.getPowerupByCode': host.plugin.powerup.getPowerupByCode,
	'date.getDailyDoc': host.plugin.date.getDailyDoc,
	'date.getTodaysDoc': host.plugin.date.getTodaysDoc,
	'settings.getSetting': host.plugin.settings.getSetting,
	'settings.registerBooleanSetting': host.plugin.settings.registerBooleanSetting,
	'settings.registerDropdownSetting': host.plugin.settings.registerDropdownSetting,
	'settings.registerNumberSetting': host.plugin.settings.registerNumberSetting,
	'settings.registerStringSetting': host.plugin.settings.registerStringSetting,
	'storage.getSynced': host.plugin.storage.getSynced,
	'storage.setSynced': host.plugin.storage.setSynced,
	'storage.getLocal': host.plugin.storage.getLocal,
	'storage.setLocal': host.plugin.storage.setLocal,
	'storage.getSession': host.plugin.storage.getSession,
	'storage.setSession': host.plugin.storage.setSession,
	'window.getFocusedPaneId': host.plugin.window.getFocusedPaneId,
	'window.getOpenPaneRemId': host.plugin.window.getOpenPaneRemId,
	'window.openRem': host.plugin.window.openRem,
	'focus.getFocusedRem': host.plugin.focus.getFocusedRem,
	'kb.getCurrentKnowledgeBaseData': host.plugin.kb.getCurrentKnowledgeBaseData,
	registerPowerup: host.plugin.app.registerPowerup,
	waitForInitialSync: host.plugin.app.waitForInitialSync,
	toast: host.plugin.app.toast,
	'richText.toString': host.plugin.richText.toString,
	'richText.normalize': (richText: RichTextInterface) => richText,
};
const positional: Record<string, string[]> = {
	'rem.findOne': ['remId'],
	'rem.findMany': ['remIds'],
	'powerup.getPowerupByCode': ['powerupCode'],
	'date.getDailyDoc': ['date'],
	'settings.getSetting': ['settingId'],
	'storage.getSynced': ['key'],
	'storage.setSynced': ['key', 'value'],
	'storage.getLocal': ['key'],
	'storage.setLocal': ['key', 'value'],
	'storage.getSession': ['key'],
	'storage.setSession': ['key', 'value'],
	'window.getOpenPaneRemId': ['paneId'],
	'window.openRem': ['remId'],
	toast: ['message'],
	'richText.toString': ['richText'],
	'richText.normalize': ['richText'],
};

const remMethods = {
	isDocument: [],
	isTodo: [],
	getTodoStatus: [],
	getChildrenRem: [],
	getDescendants: [],
	getParentRem: [],
	getPortalDirectlyIncludedRem: [],
	allRemInDocumentOrPortal: [],
	remsReferencingThis: [],
	portalsAndDocumentsIn: [],
	taggedRem: [],
	hasPowerup: ['powerupCode'],
	addPowerup: ['powerupCode'],
	getPowerupProperty: ['powerupCode', 'powerupSlot'],
	getPowerupPropertyAsRichText: ['powerupCode', 'powerupSlot'],
	setPowerupProperty: ['powerupCode', 'powerupSlot', 'value'],
	setText: ['text'],
	setParent: ['parentId', 'positionAmongstSiblings'],
	addToPortal: ['portalId'],
	removeTag: ['tagId'],
	remove: [],
} satisfies Partial<Record<keyof FakeRem, string[]>>;

async function receive(frame: Frame, { methodName, args }: Call): Promise<unknown> {
	switch (methodName) {
		case 'askToActivate':
			event(frame, 'onActivate', {
				isIndexWidget: frame === 'index',
				inSandbox: true,
				widgetOptions: {},
				widgetInstanceId: ++widgetId,
				rootURL: `${pluginOrigin}/`,
				styleSheetHREFs: [],
			});
			event(frame, 'setDarkMode', {
				darkMode: matchMedia('(prefers-color-scheme: dark)').matches,
			});
			return;
		case 'activateCompleted':
		case 'registerWidget':
		case 'registerMenuItem':
			return;
		case 'events.addListener':
			listeners.get(frame)?.add(String(args.eventId));
			return;
		case 'events.removeListener':
			listeners.get(frame)?.delete(String(args.eventId));
			return;
		case 'messaging.broadcast':
			for (const name of frames.keys()) {
				if (listeners.get(name)?.has('messaging.broadcast')) {
					event(name, 'messaging.broadcast', { message: args.message });
				}
			}
			return;
		case 'registerCommand':
			commands.add(String(args.id));
			document.getElementById('open-preview')!.removeAttribute('disabled');
			return;
		case 'widget.openPopup':
			restoreFocus = document.activeElement as HTMLElement;
			closePopup();
			popupContext = (args.contextData as object) ?? {};
			mount('review');
			return;
		case 'widget.closePopup':
			setTimeout(closePopup, 0);
			return;
		case 'widget.getWidgetContext':
			return { contextData: popupContext, widgetInstanceId: String(widgetId) };
	}
	const call = methods[methodName];
	if (Object.hasOwn(methods, methodName)) {
		const params =
			positional[methodName]?.map((key) => args[key]) ??
			(methodName.includes('register') ? [args] : []);
		return Reflect.apply(call, undefined, params);
	}
	const method = methodName.startsWith('rem.') ? methodName.slice(4) : '';
	if (Object.hasOwn(remMethods, method)) {
		if (method === 'addToPortal') await pendingPortal;
		const rem = host.requireRem(String(args.remId));
		const name = method as keyof typeof remMethods;
		const params = remMethods[name].map((key) => args[key]);
		if (args.powerupCode === 'd') {
			if (args.powerupSlot === 'd') params[1] = 'Date';
			if (args.powerupSlot === 's') params[1] = 'Timestamp';
		}
		return Reflect.apply(rem[name], rem, params);
	}
	throw new Error(`Missing simulated host endpoint ${methodName}`);
}

window.addEventListener('message', async (message: MessageEvent<Call>) => {
	const frame = [...frames].find(([, iframe]) => iframe.contentWindow === message.source)?.[0];
	if (!frame || message.origin !== 'null' || !message.data?.isIntendedForRemNoteAPIMain) return;
	const { messageId } = message.data;
	try {
		const response = await receive(frame, message.data);
		send(frame, { messageId, response: wireValue(response) });
	} catch (error) {
		const text = String(error);
		if (!text.includes('Simulated host failure')) errors.push(text);
		send(frame, { messageId, error: text });
	}
});

function invoke(command: string) {
	if (!commands.has(command)) throw new Error(`Command ${command} was not registered`);
	send('index', { callbackId: command, args: {} });
}

export interface BrowserHost {
	commands(): string[];
	errors(): string[];
	invoke(command: string): void;
	setMissingDestination(): Promise<void>;
	complete(task: 'equipment' | 'contact'): Promise<void>;
	failPortalWrite(): void;
	pausePortalWrite(): void;
	continuePortalWrite(): void;
	failRefresh(): void;
	state(): {
		todayExists: boolean;
		rolloverSections: number;
		linkedToday: string[];
		linkedAgenda: string[];
		open: string | undefined;
		toasts: string[];
		originalChildren: string[];
	};
}

declare global {
	interface Window {
		rolloverTestHost: BrowserHost;
	}
}

function labels(ids: string[]) {
	return host.findMany(ids).map((rem) => host.plainText(rem.text));
}

window.rolloverTestHost = {
	commands: () => [...commands],
	errors: () => errors.slice(),
	invoke,
	async setMissingDestination() {
		const key = await scopedKey(host.plugin, DESTINATION_KEY);
		await host.plugin.storage.setSynced(key, 'deleted-agenda');
	},
	complete: (task) => ({ equipment, contact })[task].setTodoStatus('Finished'),
	failPortalWrite: () => host.failNext('addToPortal', ({ id }) => id === contact._id),
	pausePortalWrite() {
		pendingPortal = new Promise((resolve) => {
			continuePortal = resolve;
		});
	},
	continuePortalWrite() {
		continuePortal?.();
		pendingPortal = undefined;
		continuePortal = undefined;
	},
	failRefresh: () => host.failNext('waitForInitialSync'),
	state() {
		const doc = host.getDailyDoc(today);
		const agendaTargets = host.descendants(agenda).flatMap((rem) => rem.portalTargets);
		return {
			todayExists: !!doc,
			rolloverSections: doc
				? labels(doc.children).filter((label) => label === 'Rolled over').length
				: 0,
			linkedToday: doc
				? labels(host.descendants(doc).flatMap((rem) => rem.portalTargets))
				: [],
			linkedAgenda: labels(agendaTargets),
			open: host.openRem && host.plainText(host.openRem.text),
			toasts: host.toasts.slice(),
			originalChildren: labels(project.children),
		};
	},
};

document
	.getElementById('open-preview')!
	.addEventListener('click', () => invoke('preview-rollover'));
mount('index');
