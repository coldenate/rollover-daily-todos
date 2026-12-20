import type { ReactRNPlugin, RichTextInterface } from '@remnote/plugin-sdk';

type RemRef = string | { readonly _id: string };
type TodoStatus = 'Unfinished' | 'Finished';
interface AddOptions {
	parent?: RemRef;
	todo?: TodoStatus;
	tags?: string[];
	document?: boolean;
	portal?: boolean;
}

export interface HostOperation {
	method: string;
	id?: string;
	target?: string;
	key?: string;
}

function idOf(rem: RemRef): string {
	return typeof rem === 'string' ? rem : rem._id;
}

function localDay(date: Date): string {
	return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
		.map((part) => String(part).padStart(2, '0'))
		.join('-');
}

class RichTextBuilder {
	private pieces: RichTextInterface = [];

	text(value: string): this {
		this.pieces.push(value);
		return this;
	}

	rem(rem: RemRef): this {
		this.pieces.push({ i: 'q', _id: idOf(rem) });
		return this;
	}

	async value(): Promise<RichTextInterface> {
		return structuredClone(this.pieces);
	}
}

interface RemState {
	updatedAt: number;
	parent: string | null;
	children: string[];
	portalTargets: string[];
	text: RichTextInterface;
	todo?: TodoStatus;
	tags: string[];
	remTags: string[];
	properties: Record<string, Record<string, RichTextInterface>>;
	collapsed: Record<string, boolean>;
	document: boolean;
	portal: boolean;
}

export class FakeRem {
	readonly state: RemState;

	constructor(
		private host: FakeHost,
		readonly _id: string,
		text: string,
		options: AddOptions
	) {
		this.state = {
			updatedAt: host.nextRevision(),
			parent: options.parent ? idOf(options.parent) : null,
			children: [],
			portalTargets: [],
			text: text ? [text] : [],
			todo: options.todo,
			tags: options.tags?.slice() ?? [],
			remTags: [],
			properties: {},
			collapsed: {},
			document: options.document ?? false,
			portal: options.portal ?? false,
		};
	}

	get text(): RichTextInterface {
		return structuredClone(this.state.text);
	}

	get parent(): string | null {
		return this.state.parent;
	}

	get children(): string[] {
		return this.state.children.slice();
	}

	// A portal's live targets have their own actual parents and are distinct from children.
	get portalTargets(): string[] {
		return this.state.portalTargets.filter((id) => this.host.getRem(id));
	}

	get type(): 0 | 6 {
		return this.state.portal ? 6 : 0;
	}

	get updatedAt(): number {
		return this.state.updatedAt;
	}

	async getType(): Promise<0 | 6> {
		return this.type;
	}

	async isDocument(): Promise<boolean> {
		return this.state.document;
	}

	async setIsDocument(value: boolean): Promise<void> {
		this.host.log({ method: 'setIsDocument', id: this._id });
		this.state.document = value;
	}

	async isTodo(): Promise<boolean> {
		return this.state.todo !== undefined;
	}

	async getTodoStatus(): Promise<TodoStatus | undefined> {
		return this.state.todo;
	}

	async setTodoStatus(value: TodoStatus): Promise<void> {
		this.host.log({ method: 'setTodoStatus', id: this._id });
		this.state.todo = value;
	}

	async getChildrenRem(): Promise<FakeRem[]> {
		return this.host.findMany(this.children);
	}

	async getDescendants(): Promise<FakeRem[]> {
		return this.host.descendants(this);
	}

	async getParentRem(): Promise<FakeRem | undefined> {
		return this.host.getRem(this.parent ?? undefined);
	}

	async getPortalDirectlyIncludedRem(): Promise<FakeRem[]> {
		return this.host.findMany(this.portalTargets);
	}

	async allRemInDocumentOrPortal(): Promise<FakeRem[]> {
		return this.host.descendants(this, true);
	}

	async remsReferencingThis(): Promise<FakeRem[]> {
		return this.host
			.allRems()
			.filter((rem) =>
				rem.text.some(
					(part) => typeof part !== 'string' && part.i === 'q' && part._id === this._id
				)
			);
	}

	async portalsAndDocumentsIn(): Promise<FakeRem[]> {
		return this.host
			.allRems()
			.filter(
				(rem) =>
					(rem.state.portal || rem.state.document) &&
					this.host.descendants(rem, true).includes(this)
			);
	}

	async setText(text: RichTextInterface): Promise<void> {
		this.host.log({ method: 'setText', id: this._id });
		this.state.text = structuredClone(text);
	}

	async setParent(parent: RemRef | null, position = 0): Promise<void> {
		this.host.log({
			method: 'setParent',
			id: this._id,
			target: parent ? idOf(parent) : undefined,
		});
		this.host.move(this, parent, position);
	}

	async addToPortal(portal: RemRef): Promise<void> {
		const target = this.host.requireRem(portal);
		this.host.log({ method: 'addToPortal', id: this._id, target: target._id });
		if (!target.state.portal) throw new Error(`${target._id} is not a portal`);
		if (!target.state.portalTargets.includes(this._id))
			target.state.portalTargets.push(this._id);
	}

	async removeFromPortal(portal: RemRef): Promise<void> {
		const target = this.host.requireRem(portal);
		this.host.log({ method: 'removeFromPortal', id: this._id, target: target._id });
		target.state.portalTargets = target.state.portalTargets.filter((id) => id !== this._id);
	}

	async hasPowerup(code: string): Promise<boolean> {
		return this.state.tags.includes(code);
	}

	async addPowerup(code: string): Promise<void> {
		this.host.log({ method: 'addPowerup', id: this._id, key: code });
		if (!this.host.getPowerup(code)) throw new Error(`Unregistered powerup ${code}`);
		if (!this.state.tags.includes(code)) this.state.tags.push(code);
	}

	async removePowerup(code: string): Promise<void> {
		this.host.log({ method: 'removePowerup', id: this._id, key: code });
		this.state.tags = this.state.tags.filter((tag) => tag !== code);
		delete this.state.properties[code];
	}

	async addTag(tag: RemRef): Promise<void> {
		const rem = this.host.requireRem(tag);
		this.host.log({ method: 'addTag', id: this._id, target: rem._id });
		const code = this.host.getPowerupCode(rem);
		if (code) {
			if (!this.state.tags.includes(code)) this.state.tags.push(code);
		} else if (!this.state.remTags.includes(rem._id)) {
			this.state.remTags.push(rem._id);
		}
	}

	async removeTag(tagId: string, removeProperties = false): Promise<void> {
		this.host.log({ method: 'removeTag', id: this._id, target: tagId });
		this.state.remTags = this.state.remTags.filter((value) => value !== tagId);
		const tag = this.host.getRem(tagId);
		const code = tag && this.host.getPowerupCode(tag);
		if (!code) return;
		this.state.tags = this.state.tags.filter((value) => value !== code);
		if (removeProperties) delete this.state.properties[code];
	}

	async taggedRem(): Promise<FakeRem[]> {
		const code = this.host.getPowerupCode(this);
		return this.host
			.allRems()
			.filter(
				(rem) =>
					rem.state.remTags.includes(this._id) ||
					(code !== undefined && rem.state.tags.includes(code))
			);
	}

	async getPowerupPropertyAsRichText(code: string, key: string): Promise<RichTextInterface> {
		return structuredClone(this.state.properties[code]?.[key] ?? []);
	}

	async getPowerupProperty(code: string, key: string): Promise<string> {
		return this.host.plainText(await this.getPowerupPropertyAsRichText(code, key));
	}

	async setPowerupProperty(code: string, key: string, value: RichTextInterface): Promise<void> {
		this.host.log({ method: 'setPowerupProperty', id: this._id, key: `${code}.${key}` });
		if (!this.host.hasSlot(code, key)) return;
		if (!this.state.tags.includes(code)) this.state.tags.push(code);
		(this.state.properties[code] ??= {})[key] = structuredClone(value);
	}

	async isCollapsed(portal: RemRef): Promise<boolean> {
		return this.state.collapsed[idOf(portal)] ?? false;
	}

	async setIsCollapsed(collapsed: boolean, portal: RemRef): Promise<boolean> {
		this.host.log({ method: 'setIsCollapsed', id: this._id, target: idOf(portal) });
		this.state.collapsed[idOf(portal)] = collapsed;
		return collapsed;
	}

	async collapse(portal?: RemRef): Promise<void> {
		await this.setIsCollapsed(true, portal ?? this);
	}

	async remove(): Promise<void> {
		this.host.log({ method: 'remove', id: this._id });
		this.host.remove(this);
	}
}

type SettingValue = string | number | boolean;
type Setting = { id: string; defaultValue?: SettingValue };
type PowerupDefinition = Parameters<ReactRNPlugin['app']['registerPowerup']>[0];

export class FakeHost {
	readonly operations: HostOperation[] = [];
	readonly toasts: string[] = [];
	readonly commands = new Map<string, Parameters<ReactRNPlugin['app']['registerCommand']>[0]>();
	readonly plugin: ReactRNPlugin;
	focusedRem?: FakeRem;
	openRem?: FakeRem;
	popup?: { name: string; data: unknown };
	private rems = new Map<string, FakeRem>();
	private dailyDocs = new Map<string, string>();
	private powerups = new Map<string, { rem: FakeRem; slots: Set<string> }>();
	private settings = new Map<string, SettingValue | undefined>();
	private settingDefaults = new Map<string, SettingValue | undefined>();
	private synced = new Map<string, unknown>();
	private local = new Map<string, unknown>();
	private session = new Map<string, unknown>();
	private blockedSync?: Promise<void>;
	private failures: Array<(operation: HostOperation) => boolean> = [];
	private nextId = 1;
	private revision = 0;

	constructor(
		private now: () => Date = () => new Date(),
		kbId = 'test-kb'
	) {
		const registerSetting = async (setting: Setting) => {
			this.settingDefaults.set(setting.id, setting.defaultValue);
		};
		const read = <T>(storage: Map<string, unknown>, key: string | undefined): T | undefined =>
			key === undefined ? undefined : (structuredClone(storage.get(key)) as T | undefined);
		const write = (
			type: string,
			storage: Map<string, unknown>,
			key: string,
			value: unknown
		) => {
			this.log({ method: type, key });
			storage.set(key, structuredClone(value));
		};
		const api = {
			rem: {
				findOne: async (id?: string) => this.sdkValue(this.getRem(id)),
				findMany: async (rems: RemRef[]) => this.sdkValue(this.findMany(rems)),
				createRem: async () => this.sdkValue(this.create('createRem')),
				createPortal: async () =>
					this.sdkValue(this.create('createPortal', { portal: true })),
				moveRems: async (rems: RemRef[], parent: RemRef, position: number) => {
					for (const [offset, rem] of rems.entries()) {
						this.log({ method: 'moveRems', id: idOf(rem), target: idOf(parent) });
						this.move(this.requireRem(rem), parent, position + offset);
					}
				},
			},
			powerup: {
				getPowerupByCode: async (code: string) => this.sdkValue(this.getPowerup(code)),
			},
			date: {
				getDailyDoc: async (date: Date) =>
					this.sdkValue(this.getOrCreateDay('getDailyDoc', date)),
				getTodaysDoc: async () =>
					this.sdkValue(this.getOrCreateDay('getTodaysDoc', this.now())),
			},
			richText: {
				toString: async (text: RichTextInterface) => this.plainText(text),
				text: (text: string) => new RichTextBuilder().text(text),
				rem: (rem: RemRef) => new RichTextBuilder().rem(rem),
			},
			settings: {
				registerBooleanSetting: registerSetting,
				registerNumberSetting: registerSetting,
				registerDropdownSetting: registerSetting,
				registerStringSetting: registerSetting,
				getSetting: async (id: string) =>
					this.settings.get(id) ?? this.settingDefaults.get(id),
			},
			storage: {
				getSynced: async <T>(key?: string) => read<T>(this.synced, key),
				setSynced: async (key: string, value: unknown) =>
					write('setSynced', this.synced, key, value),
				getLocal: async <T>(key?: string) => read<T>(this.local, key),
				setLocal: async (key: string, value: unknown) =>
					write('setLocal', this.local, key, value),
				getSession: async <T>(key?: string) => read<T>(this.session, key),
				setSession: async (key: string, value: unknown) =>
					write('setSession', this.session, key, value),
			},
			kb: {
				getCurrentKnowledgeBaseData: async () => ({
					_id: kbId,
					name: 'Test knowledge base',
				}),
			},
			app: {
				waitForInitialSync: async () => {
					this.log({ method: 'waitForInitialSync' });
					await this.blockedSync;
				},
				registerPowerup: async (definition: PowerupDefinition) => {
					const slots =
						'slots' in definition.options
							? definition.options.slots
							: definition.options.properties;
					this.definePowerup(
						definition.code,
						slots.map(({ code }) => code),
						definition.name
					);
				},
				registerCommand: async (
					command: Parameters<ReactRNPlugin['app']['registerCommand']>[0]
				) => {
					this.commands.set(command.id, command);
				},
				registerWidget: async () => {},
				toast: async (message: string) => {
					this.toasts.push(message);
				},
			},
			focus: { getFocusedRem: async () => this.sdkValue(this.focusedRem) },
			window: {
				openRem: async (rem: RemRef) => {
					this.openRem = this.requireRem(rem);
				},
				getFocusedPaneId: async () => 'test-pane',
				getOpenPaneRemIds: async () => (this.openRem ? [this.openRem._id] : []),
				getOpenPaneRemId: async () => this.openRem?._id,
			},
			widget: {
				openPopup: async (name: string, data: unknown) => {
					this.popup = { name, data };
				},
				closePopup: async () => {
					this.popup = undefined;
				},
			},
		};
		// RemNote's SDK exposes nominal types and many APIs outside the plugin's host subset.
		this.plugin = api as unknown as ReactRNPlugin;
	}

	setSetting(id: string, value: SettingValue): void {
		this.settings.set(id, value);
	}

	getRem(id?: string): FakeRem | undefined {
		return id === undefined ? undefined : this.rems.get(id);
	}

	requireRem(ref: RemRef): FakeRem {
		const id = idOf(ref);
		const rem = this.getRem(id);
		if (!rem) throw new Error(`Unknown Rem ${id}`);
		return rem;
	}

	addRem(text: string, options: AddOptions = {}): FakeRem {
		const rem = new FakeRem(this, `rem-${this.nextId++}`, text, options);
		if (options.parent) this.requireRem(options.parent).state.children.push(rem._id);
		for (const tag of options.tags ?? []) this.definePowerup(tag);
		this.rems.set(rem._id, rem);
		return rem;
	}

	addDailyDoc(day: string, title = day): FakeRem {
		const existing = this.getDailyDoc(day);
		if (existing) return existing;
		const folder = this.definePowerup('d', ['Date', 'Timestamp'], 'Daily Documents');
		folder.state.document = true;
		const rem = this.addRem(title, { document: true, parent: folder, tags: ['d'] });
		const [year, month, date] = day.split('-').map(Number);
		const timestamp = new Date(year, month - 1, date).getTime() / 1000;
		rem.state.properties.d = { Date: [day], Timestamp: [String(timestamp)] };
		this.dailyDocs.set(day, rem._id);
		return rem;
	}

	getDailyDoc(day: string): FakeRem | undefined {
		return this.getRem(this.dailyDocs.get(day));
	}

	findMany(rems: RemRef[]): FakeRem[] {
		return rems.flatMap((ref) => {
			const rem = this.getRem(idOf(ref));
			return rem ? [rem] : [];
		});
	}

	allRems(): FakeRem[] {
		return [...this.rems.values()];
	}

	descendants(root: RemRef, includePortals = false): FakeRem[] {
		const result: FakeRem[] = [];
		const seen = new Set([idOf(root)]);
		const visit = (rem: FakeRem) => {
			const ids = includePortals ? [...rem.children, ...rem.portalTargets] : rem.children;
			for (const child of this.findMany(ids)) {
				if (seen.has(child._id)) continue;
				seen.add(child._id);
				result.push(child);
				visit(child);
			}
		};
		visit(this.requireRem(root));
		return result;
	}

	snapshot() {
		return structuredClone({
			rems: this.allRems().map((rem) => ({ id: rem._id, ...rem.state })),
			synced: [...this.synced],
			local: [...this.local],
			session: [...this.session],
		});
	}

	failNext(method: string, match: (operation: HostOperation) => boolean = () => true): void {
		this.failures.push((operation) => operation.method === method && match(operation));
	}

	blockInitialSync(): () => void {
		let release!: () => void;
		this.blockedSync = new Promise((resolve) => {
			release = resolve;
		});
		return () => {
			this.blockedSync = undefined;
			release();
		};
	}

	log(operation: HostOperation): void {
		this.operations.push(operation);
		const index = this.failures.findIndex((matches) => matches(operation));
		if (index !== -1) {
			this.failures.splice(index, 1);
			throw new Error(`Simulated host failure in ${operation.method}`);
		}
		const takesPortalTarget = ['addToPortal', 'removeFromPortal'].includes(operation.method);
		const rem = this.getRem(takesPortalTarget ? operation.target : operation.id);
		if (rem) rem.state.updatedAt = this.nextRevision();
	}

	nextRevision(): number {
		return ++this.revision;
	}

	getPowerup(code: string): FakeRem | undefined {
		return this.powerups.get(code)?.rem;
	}

	getPowerupCode(rem: FakeRem): string | undefined {
		for (const [code, powerup] of this.powerups) if (powerup.rem === rem) return code;
	}

	hasSlot(code: string, slot: string): boolean {
		return this.powerups.get(code)?.slots.has(slot) ?? false;
	}

	plainText(text: RichTextInterface): string {
		return text
			.map((part) => {
				if (typeof part === 'string') return part;
				if (part.i === 'q') return this.plainText(this.getRem(part._id)?.text ?? []);
				return 'text' in part ? part.text : '';
			})
			.join('');
	}

	move(rem: FakeRem, parent: RemRef | null, position: number): void {
		const previous = this.getRem(rem.parent ?? undefined);
		const next = parent ? this.requireRem(parent) : undefined;
		for (let ancestor = next; ancestor; ancestor = this.getRem(ancestor.parent ?? undefined)) {
			if (ancestor === rem) throw new Error('Cannot move a Rem into its own subtree');
		}
		if (previous)
			previous.state.children = previous.state.children.filter((id) => id !== rem._id);
		rem.state.parent = next?._id ?? null;
		next?.state.children.splice(position, 0, rem._id);
	}

	remove(rem: FakeRem): void {
		this.move(rem, null, 0);
		for (const child of this.findMany(rem.children)) this.remove(child);
		this.rems.delete(rem._id);
	}

	private definePowerup(code: string, slots: string[] = [], name = code): FakeRem {
		let powerup = this.powerups.get(code);
		if (!powerup) {
			powerup = { rem: this.addRem(name), slots: new Set() };
			this.powerups.set(code, powerup);
		}
		for (const slot of slots) powerup.slots.add(slot);
		return powerup.rem;
	}

	private sdkValue(value: unknown): unknown {
		if (Array.isArray(value)) return value.map((item: unknown) => this.sdkValue(item));
		if (!(value instanceof FakeRem)) return value;
		// RemNote sends these fields by value. A later API lookup returns a fresh view.
		const snapshot = {
			parent: value.parent,
			children: value.children,
			text: value.text,
			type: value.type,
			updatedAt: value.updatedAt,
		};
		return new Proxy(value, {
			get: (target, key) => {
				if (Object.hasOwn(snapshot, key)) return snapshot[key as keyof typeof snapshot];
				const member: unknown = Reflect.get(target, key, target);
				if (typeof member !== 'function') return member;
				return async (...args: unknown[]) =>
					this.sdkValue(await Reflect.apply(member, target, args));
			},
		});
	}

	private create(method: string, options?: AddOptions): FakeRem {
		this.log({ method });
		return this.addRem('', options);
	}

	private getOrCreateDay(method: string, date: Date): FakeRem {
		const day = localDay(date);
		this.log({ method, key: day });
		return this.getDailyDoc(day) ?? this.addDailyDoc(day);
	}
}
