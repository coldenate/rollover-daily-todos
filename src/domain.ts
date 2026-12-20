// Shared between the index widget and the review popup. Dates are local YYYY-MM-DD strings.
export interface Preferences {
	schedule: 'first-use' | 'at-time' | 'manual';
	time: string;
	lookback: number;
	includeDaily: boolean;
	portalMode: boolean;
	groupBySource: boolean;
	destinationId?: string;
	debug: boolean;
	labs: { reminders: boolean; upcoming: boolean; keep: boolean };
}

export interface Source {
	id: string;
	title: string;
	kind: 'daily' | 'omni' | 'reminder' | 'kept';
	day?: string;
}

export interface Task {
	id: string;
	title: string;
	source: Source;
	// Parent chain from just below source to direct parent (source itself excluded).
	path: Array<{ id: string; title: string }>;
	parentId?: string;
	action: 'portal' | 'move';
	due?: string;
}

export type SkipReason =
	| 'completed'
	| 'excluded'
	| 'duplicate'
	| 'deferred'
	| 'already-present'
	| 'unavailable'
	| 'changed'
	| 'protected'
	| 'daily-title'
	| 'outside-window';
export interface Skipped {
	reason: SkipReason;
	id?: string;
	title?: string;
}
export interface Destination {
	id?: string;
	title: string;
	kind: 'today' | 'fixed';
}

export interface Plan {
	day: string;
	destination: Destination;
	tasks: Task[];
	skipped: Skipped[];
	blocked?: string;
}

export interface RunResult {
	outcome: 'success' | 'empty' | 'blocked' | 'partial' | 'failed';
	at: string;
	added: number;
	moved: number;
	skipped: number;
	destinationId?: string;
	message: string;
}

export interface RunProgress {
	current: number;
	total: number;
}

export interface Review {
	plan: Plan;
	prefs: Preferences;
	lastRun?: RunResult;
	nextRun: string;
	upcoming?: Task[];
	keepAtCapacity?: boolean;
}

export interface Applied {
	added: string[];
	moved: string[];
	skipped: Skipped[];
	destinationId?: string;
	errors: string[];
}

export interface LabState {
	reminders: Record<string, string>;
	kept: string[];
	dismissed: string[];
}
