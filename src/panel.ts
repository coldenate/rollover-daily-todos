import type { Review, RunProgress, RunResult } from './domain';

export interface ReminderTarget {
	id: string;
	title: string;
	day?: string;
}

export interface ReviewPanelProps {
	review?: Review;
	result?: RunResult;
	progress?: RunProgress;
	loading: boolean;
	busy: boolean;
	error?: string;
	// When opening Remind me on…, start with a date chooser for this task.
	reminder?: ReminderTarget;
	// Only offered from a document that can receive the upcoming view.
	insertTarget?: { id: string; title: string };
	initialPage?: 'preview' | 'upcoming' | 'diagnostics' | 'reminder';
	onRefresh: () => void;
	onRun: () => void;
	onClose: () => void;
	onOpen: (id: string) => void;
	onInsert: () => void;
	onDismiss: (id: string) => void;
	onRemind: (id: string, day: string | null) => void;
	onResetDestination: () => void;
}
