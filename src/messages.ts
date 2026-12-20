import type { Plan, Review, RunProgress, RunResult, Task } from './domain';
import type { ReviewPanelProps } from './panel';

export type PopupContext = Pick<ReviewPanelProps, 'initialPage' | 'reminder' | 'insertTarget'>;

export type Action =
	| { kind: 'preview' }
	| { kind: 'rollover'; expected: Plan }
	| { kind: 'insert'; destinationId: string; tasks: Task[] }
	| { kind: 'remind'; id: string; day: string | null }
	| { kind: 'dismiss'; id: string }
	| { kind: 'reset' };

export interface Request {
	type: 'rollover-request';
	id: string;
	action: Action;
}

export interface Response {
	type: 'rollover-response';
	id: string;
	review?: Review;
	result?: RunResult;
	progress?: RunProgress;
	error?: string;
	close?: boolean;
}
