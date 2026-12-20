import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { version } from '../../package.json';
import { dayKey, shiftDay, validDay } from '../core/calendar';
import type { Plan, Review, RunResult, SkipReason, Source, Task } from '../domain';
import type { ReminderTarget, ReviewPanelProps } from '../panel';
import './review.css';

const paths = {
	rollover: 'M5 8h12m0 0-3-3m3 3-3 3M17 14H5m0 0 3-3m-3 3 3 3',
	refresh: 'M17.7 8A7 7 0 0 0 5 7l-2 3m0 0V5m0 5h5m-3.7 4A7 7 0 0 0 17 15l2-3m0 0v5m0-5h-5',
	close: 'm6 6 10 10M16 6 6 16',
	calendar:
		'M5 6h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Zm2-3v6m8-6v6M3 11h16m-9 4h2',
	document: 'M6 3h7l4 4v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v5h4M8 12h6m-6 4h4',
	open: 'M12 5h5v5m0-5-7 7m-1-6H6a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3',
	task: 'M6 4h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
	move: 'M4 11h14m0 0-5-5m5 5-5 5',
	back: 'M18 11H4m0 0 5-5m-5 5 5 5',
	chevron: 'm8 5 6 6-6 6',
	warning:
		'M9.4 4.5a1.8 1.8 0 0 1 3.2 0l6.5 11.7a1.8 1.8 0 0 1-1.6 2.7h-13a1.8 1.8 0 0 1-1.6-2.7L9.4 4.5ZM11 9v4m0 2.8v.2',
	info: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-9v5m0-8v.2',
	check: 'm5 11 4 4 8-8',
	clock: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-12v5l3 2',
	bell: 'M5 9a6 6 0 0 1 12 0c0 4 2 4 2 6H3c0-2 2-2 2-6Zm4 9a2 2 0 0 0 4 0',
	copy: 'M9 8h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Zm5-3V4a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h1',
};

type IconName = keyof typeof paths;
type Page = NonNullable<ReviewPanelProps['initialPage']>;

const pageTitle: Record<Page, string> = {
	preview: 'Preview rollover',
	upcoming: 'Upcoming',
	diagnostics: 'Diagnostics',
	reminder: 'Remind me on…',
};

const skipLabels: Record<SkipReason, string> = {
	completed: 'Completed task or branch',
	excluded: 'Excluded by Do Not Rollover',
	duplicate: 'Found in more than one source',
	deferred: 'Reminder date still ahead',
	'already-present': 'Already in the destination',
	unavailable: 'Task or source unavailable',
	changed: 'Changed since preview',
	protected: 'Inside rollover output or protected content',
	'daily-title': 'Daily Doc titles stay in place',
	'outside-window': 'Outside the selected date range',
};

const runLabels: Record<RunResult['outcome'], string> = {
	success: 'Completed',
	empty: 'Nothing to roll over',
	blocked: 'Blocked',
	partial: 'Partially completed',
	failed: 'Failed',
};

const formatDay = new Intl.DateTimeFormat(undefined, {
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	timeZone: 'UTC',
});
const formatRun = new Intl.DateTimeFormat(undefined, {
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
});
const formatTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function dayLabel(day: string) {
	return validDay(day) ? formatDay.format(new Date(`${day}T00:00:00Z`)) : day;
}

function runDate(at: string) {
	const date = new Date(at);
	if (Number.isNaN(date.getTime())) return at;
	return dayKey(date) === dayKey(new Date()) ? formatTime.format(date) : formatRun.format(date);
}

function taskCount(count: number) {
	return `${count} ${count === 1 ? 'task' : 'tasks'}`;
}

function groupedTasks(tasks: Task[]) {
	const groups = new Map<string, { source?: Source; tasks: Task[] }>();
	for (const task of tasks) {
		const source = task.source.id === task.id ? undefined : task.source;
		const key = source?.id ?? '';
		const group = groups.get(key);
		if (group) group.tasks.push(task);
		else groups.set(key, { source, tasks: [task] });
	}
	return [...groups.values()];
}

function groupedSkips(skipped: Plan['skipped']) {
	const groups = new Map<SkipReason, Plan['skipped']>();
	for (const item of skipped) {
		const group = groups.get(item.reason);
		if (group) group.push(item);
		else groups.set(item.reason, [item]);
	}
	return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
}

function Icon({
	name,
	size = 15,
	className = '',
}: {
	name: IconName;
	size?: number;
	className?: string;
}) {
	return (
		<svg
			className={`rr-icon ${className}`}
			width={size}
			height={size}
			viewBox="0 0 22 22"
			fill="none"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d={paths[name]} />
		</svg>
	);
}

function IconButton({
	icon,
	label,
	onClick,
	disabled,
}: {
	icon: IconName;
	label: string;
	onClick: () => void;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			className="rr-button rr-button--icon"
			aria-label={label}
			title={label}
			onClick={onClick}
			disabled={disabled}
		>
			<Icon name={icon} size={16} />
		</button>
	);
}

function State({
	title,
	detail,
	icon = 'info',
	warning,
	role,
	children,
}: {
	title: string;
	detail?: string;
	icon?: IconName;
	warning?: boolean;
	role?: 'status' | 'alert';
	children?: ReactNode;
}) {
	return (
		<div className={`rr-state${warning ? ' rr-state--warning' : ''}`} role={role}>
			<Icon name={icon} size={17} />
			<div>
				<h2 className="rr-section-title">{title}</h2>
				{detail && <p className="rr-note">{detail}</p>}
				{children && <div className="rr-control-row">{children}</div>}
			</div>
		</div>
	);
}

function TaskLink({
	task,
	onOpen,
	showDate,
}: {
	task: Task;
	onOpen: ReviewPanelProps['onOpen'];
	showDate?: boolean;
}) {
	const context = task.path
		.map(({ title }) => title)
		.filter(Boolean)
		.join(' › ');
	const due = task.due ?? task.source.day;
	const label = [`Open task ${task.title}`, context, showDate && due ? dayLabel(due) : '']
		.filter(Boolean)
		.join(', ');
	return (
		<button
			type="button"
			className="rr-link rr-task-link"
			onClick={() => onOpen(task.id)}
			aria-label={label}
		>
			<Icon name="task" size={16} />
			<span className="rr-task-label">
				<span className="rr-task-title">{task.title}</span>
				{context && <span className="rr-context">{context}</span>}
				{showDate && due && (
					<time className="rr-date-label" dateTime={due}>
						{dayLabel(due)}
					</time>
				)}
			</span>
		</button>
	);
}

function Destination({ plan, onOpen }: { plan: Plan; onOpen: ReviewPanelProps['onOpen'] }) {
	const { destination } = plan;
	const { id } = destination;
	const label = destination.kind === 'today' ? 'Today’s Note' : 'Fixed destination';
	const title =
		destination.kind === 'today' &&
		/^(today|today’s note|today's note)$/i.test(destination.title)
			? dayLabel(plan.day)
			: destination.title;
	return (
		<div className="rr-destination">
			<Icon name={destination.kind === 'today' ? 'calendar' : 'document'} size={22} />
			<div>
				<span className="rr-destination-label">{label}</span>
				<div className="rr-destination-title">
					{id && !plan.blocked ? (
						<button
							type="button"
							className="rr-link"
							onClick={() => onOpen(id)}
							aria-label={`Open destination ${title}`}
						>
							<span>{title}</span>
							<Icon name="open" size={12} />
						</button>
					) : (
						title
					)}
				</div>
			</div>
		</div>
	);
}

function Tasks({
	tasks,
	keep,
	busy,
	onOpen,
	onDismiss,
}: {
	tasks: Task[];
	keep: boolean;
	busy: boolean;
	onOpen: ReviewPanelProps['onOpen'];
	onDismiss: ReviewPanelProps['onDismiss'];
}) {
	const moving = tasks.filter((task) => task.action === 'move').length;
	const linking = tasks.length - moving;
	return (
		<section className="rr-block" aria-label="Tasks ready to roll over">
			<h2 className="rr-section-title" aria-live="polite">
				{taskCount(tasks.length)} ready to roll over
			</h2>
			<p className="rr-note">
				{!moving
					? 'Check a task in the portal to complete it in the original note.'
					: !linking
						? 'Move takes the original tasks and all their children, including completed subtasks.'
						: `${taskCount(linking)} will stay linked. Move takes the original task and all its children, including completed subtasks.`}
			</p>
			{groupedTasks(tasks).map(({ source, tasks: sourceTasks }) => (
				<section
					className="rr-group"
					key={source?.id ?? ''}
					aria-label={source ? `Source ${source.title}` : 'Individual tasks'}
				>
					<h3 className="rr-group-title">
						{source ? (
							<button
								type="button"
								className="rr-link"
								onClick={() => onOpen(source.id)}
								aria-label={`Open source ${source.title}`}
							>
								<Icon
									name={source.kind === 'daily' ? 'calendar' : 'document'}
									size={14}
								/>
								<span>{source.title}</span>
								<Icon name="open" size={11} />
							</button>
						) : (
							<span className="rr-single-label">Individual tasks</span>
						)}
						<span className="rr-count">{taskCount(sourceTasks.length)}</span>
					</h3>
					<ul className="rr-task-list">
						{sourceTasks.map((task) => (
							<li key={task.id} className="rr-task-layout">
								<div className="rr-task-main">
									<TaskLink task={task} onOpen={onOpen} />
								</div>
								{(task.action === 'move' ||
									(keep && task.source.kind === 'kept')) && (
									<div className="rr-task-meta">
										{task.action === 'move' && (
											<span className="rr-action--move">
												<Icon name="move" size={12} />
												Move
											</span>
										)}
										{keep && task.source.kind === 'kept' && (
											<IconButton
												icon="close"
												label={`Dismiss kept task ${task.title}`}
												disabled={busy}
												onClick={() => onDismiss(task.id)}
											/>
										)}
									</div>
								)}
							</li>
						))}
					</ul>
				</section>
			))}
		</section>
	);
}

function Skips({
	skipped,
	onOpen,
}: {
	skipped: Plan['skipped'];
	onOpen: ReviewPanelProps['onOpen'];
}) {
	if (!skipped.length) return null;
	const present = skipped.filter((item) => item.reason === 'already-present').length;
	const count = skipped.length - present;
	const summary = [present && `${present} already here`, count && `${count} skipped`]
		.filter(Boolean)
		.join(' · ');
	return (
		<details className="rr-disclosure">
			<summary>
				<Icon name="chevron" size={12} className="rr-chevron" />
				{summary}
			</summary>
			<ul className="rr-reason-list">
				{groupedSkips(skipped).map(([reason, items]) => {
					const named = items.filter((item) => item.title);
					return (
						<li className="rr-reason-item" key={reason}>
							<span>{skipLabels[reason]}</span>
							<span className="rr-count">{items.length}</span>
							{named.length > 0 && (
								<ul className="rr-skipped-titles">
									{named.map(({ title, id }, index) => (
										<li key={id ?? index}>
											{id && reason !== 'unavailable' ? (
												<button
													type="button"
													className="rr-link"
													aria-label={`Open skipped item ${title}`}
													onClick={() => onOpen(id)}
												>
													{title}
													<Icon name="open" size={11} />
												</button>
											) : (
												title
											)}
										</li>
									))}
								</ul>
							)}
						</li>
					);
				})}
			</ul>
		</details>
	);
}

function RunStatus({ review }: { review: Review }) {
	return (
		<dl className="rr-run">
			<div>
				<dt>Last run</dt>
				<dd>
					{review.lastRun ? (
						<>
							{review.lastRun.outcome === 'empty'
								? 'No new tasks'
								: runLabels[review.lastRun.outcome]}{' '}
							· <time dateTime={review.lastRun.at}>{runDate(review.lastRun.at)}</time>
						</>
					) : (
						'No runs yet'
					)}
				</dd>
			</div>
			<div>
				<dt>Next run</dt>
				<dd>{review.nextRun}</dd>
			</div>
		</dl>
	);
}

function RunFeedback({
	result,
	refresh,
	disabled,
}: {
	result: RunResult;
	refresh: ReviewPanelProps['onRefresh'];
	disabled: boolean;
}) {
	const warning = ['blocked', 'partial', 'failed'].includes(result.outcome);
	return (
		<State
			title={runLabels[result.outcome]}
			detail={result.message}
			icon={warning ? 'warning' : 'check'}
			warning={warning}
			role={warning ? 'alert' : 'status'}
		>
			{warning && (
				<button
					type="button"
					className="rr-button rr-button--outline"
					onClick={refresh}
					disabled={disabled}
				>
					Refresh preview
				</button>
			)}
		</State>
	);
}

function Diagnostics({ review, result }: { review?: Review; result?: RunResult }) {
	const [copyState, setCopyState] = useState<'initial' | 'copied' | 'select'>('initial');
	const lastRun = result ?? review?.lastRun;
	const counts: Array<[string, string | number]> = [];
	if (review) {
		const { tasks, skipped } = review.plan;
		const moving = tasks.filter((task) => task.action === 'move').length;
		counts.push(
			['Preview', review.plan.blocked ? 'Blocked' : 'Ready'],
			['Source groups', groupedTasks(tasks).length],
			['Eligible tasks', tasks.length],
			['Tasks to link through portals', tasks.length - moving],
			['Tasks to move', moving],
			['Skipped candidates', skipped.length],
			...groupedSkips(skipped).map(([reason, items]): [string, number] => [
				skipLabels[reason],
				items.length,
			])
		);
	}
	if (lastRun) {
		counts.push(
			['Last run', runLabels[lastRun.outcome]],
			['Tasks linked through portals', lastRun.added],
			['Tasks moved', lastRun.moved],
			['Skipped at run', lastRun.skipped]
		);
	}
	if (!counts.length)
		return <State title="No diagnostics yet" detail="Refresh to check rollover status." />;

	const report = [
		`Rollover Daily Todos ${version} diagnostics`,
		...counts.map(([label, value]) => `${label}: ${value}`),
	].join('\n');
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(report);
			setCopyState('copied');
		} catch {
			setCopyState('select');
		}
	};

	return (
		<>
			<p className="rr-note">
				This support report contains counts and outcomes. It omits note titles, content and
				IDs.
			</p>
			<dl className="rr-diagnostics">
				{counts.map(([label, value]) => (
					<div className="rr-diagnostic-row" key={label}>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>
			<div className="rr-control-row">
				<button
					type="button"
					className="rr-button rr-button--outline"
					onClick={() => void copy()}
				>
					<Icon name="copy" /> Copy support report
				</button>
				{copyState === 'copied' && (
					<span className="rr-note" role="status">
						Copied
					</span>
				)}
			</div>
			{copyState === 'select' && (
				<label className="rr-copy-fallback">
					<span className="rr-note">Select and copy this report.</span>
					<textarea
						className="rr-date"
						rows={4}
						value={report}
						readOnly
						onFocus={(event) => event.currentTarget.select()}
					/>
				</label>
			)}
		</>
	);
}

function Upcoming({
	review,
	insertTarget,
	onOpen,
}: {
	review?: Review;
	insertTarget?: ReviewPanelProps['insertTarget'];
	onOpen: ReviewPanelProps['onOpen'];
}) {
	const tasks = review?.upcoming ?? [];
	if (!review) return <State title="Upcoming tasks unavailable" detail="Refresh to try again." />;
	if (!review.prefs.labs.upcoming)
		return (
			<State
				title="Upcoming is off"
				detail="You can enable Upcoming in Rollover Daily Todos settings."
			/>
		);
	if (!tasks.length)
		return (
			<State
				title="Nothing upcoming"
				detail="No dated tasks or reminders are due in the next seven days."
				icon="calendar"
			/>
		);

	return (
		<section className="rr-upcoming" aria-label="Tasks in the next seven days">
			<h2 className="rr-section-title">{taskCount(tasks.length)} in the next seven days</h2>
			{insertTarget ? (
				<p className="rr-note">
					Insert into {insertTarget.title}. Checkboxes stay linked. Inserting again adds
					new dates and keeps earlier entries.
				</p>
			) : (
				<p className="rr-note">Open a document to insert this view.</p>
			)}
			<ul className="rr-task-list">
				{tasks.map((task) => (
					<li key={task.id} className="rr-upcoming-task">
						<TaskLink task={task} onOpen={onOpen} showDate />
						<button
							type="button"
							className="rr-link rr-source-link"
							onClick={() => onOpen(task.source.id)}
							aria-label={`Open source ${task.source.title} for ${task.title}`}
						>
							{task.source.title}
							<Icon name="open" size={11} />
						</button>
					</li>
				))}
			</ul>
		</section>
	);
}

function ReminderForm({
	target,
	busy,
	onOpen,
	onRemind,
}: {
	target: ReminderTarget;
	busy: boolean;
	onOpen: ReviewPanelProps['onOpen'];
	onRemind: ReviewPanelProps['onRemind'];
}) {
	const [day, setDay] = useState(target.day ?? '');
	const today = dayKey(new Date());
	const canSave = validDay(day) && day >= today && day !== target.day && !busy;
	useEffect(() => {
		setDay(target.day ?? '');
	}, [target.id, target.day]);

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (canSave) onRemind(target.id, day);
	};

	return (
		<>
			<h2 className="rr-section-title">
				<button
					type="button"
					className="rr-link rr-reminder-title"
					onClick={() => onOpen(target.id)}
					aria-label={`Open task ${target.title}`}
				>
					<Icon name="task" size={13} />
					<span>{target.title}</span>
					<Icon name="open" size={12} />
				</button>
			</h2>
			<p className="rr-note">
				Rollover will bring this task back on or after the date you choose.
			</p>
			{target.day && (
				<p className="rr-note rr-reminder-current" role="status">
					Current reminder <time dateTime={target.day}>{dayLabel(target.day)}</time>
				</p>
			)}
			<form className="rr-reminder" onSubmit={submit}>
				<label className="rr-date-label" htmlFor="rr-reminder-date">
					Return date
				</label>
				<div className="rr-control-row">
					<input
						id="rr-reminder-date"
						className="rr-date"
						type="date"
						min={today}
						max="9999-12-31"
						value={day}
						onChange={(event) => setDay(event.currentTarget.value)}
						required
						disabled={busy}
					/>
					<button
						type="button"
						className="rr-button rr-button--outline"
						disabled={busy}
						onClick={() => setDay(shiftDay(today, 1))}
					>
						Tomorrow
					</button>
					<button
						type="button"
						className="rr-button rr-button--outline"
						disabled={busy}
						onClick={() => setDay(shiftDay(today, 7))}
					>
						Next week
					</button>
				</div>
				<div className="rr-control-row">
					<button
						type="submit"
						className="rr-button rr-button--primary"
						disabled={!canSave}
					>
						Save reminder
					</button>
					{target.day && (
						<button
							type="button"
							className="rr-button"
							disabled={busy}
							onClick={() => onRemind(target.id, null)}
						>
							Clear reminder
						</button>
					)}
				</div>
			</form>
		</>
	);
}

export function ReviewPanel(props: ReviewPanelProps) {
	const {
		review,
		result,
		loading,
		busy,
		error,
		reminder,
		insertTarget,
		onRefresh,
		onRun,
		onClose,
		onOpen,
		onInsert,
		onDismiss,
		onRemind,
		onResetDestination,
	} = props;
	const [page, setPage] = useState<Page>(props.initialPage ?? 'preview');
	const title = useRef<HTMLHeadingElement>(null);
	const openResult = useRef<HTMLButtonElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const canAct = !loading && !busy;
	const progressText = props.progress
		? `Task ${props.progress.current} of ${props.progress.total}`
		: 'Updating…';
	const plan = review?.plan;
	const count = plan?.tasks.length ?? 0;
	const showUpcoming = review?.prefs.labs.upcoming;
	const completedDestination =
		result?.outcome === 'success' &&
		!error &&
		!count &&
		!plan?.blocked &&
		plan?.destination.id === result.destinationId
			? result.destinationId
			: undefined;

	useEffect(() => {
		title.current?.focus();
		if (content.current) content.current.scrollTop = 0;
	}, [page]);
	useEffect(() => {
		if ((result || error) && content.current) content.current.scrollTop = 0;
		if (result?.outcome === 'success') openResult.current?.focus({ preventScroll: true });
	}, [result, error]);
	useEffect(() => {
		const closeOnEscape = (event: KeyboardEvent) => {
			if (event.key !== 'Escape' || event.defaultPrevented) return;
			event.preventDefault();
			onClose();
		};
		document.addEventListener('keydown', closeOnEscape);
		return () => document.removeEventListener('keydown', closeOnEscape);
	}, [onClose]);

	return (
		<section className="rollover-review" aria-labelledby="rr-title">
			<header className="rr-header">
				<div className="rr-title">
					<span className="rr-title-icon">
						<Icon
							name={
								page === 'upcoming'
									? 'calendar'
									: page === 'reminder'
										? 'bell'
										: 'rollover'
							}
							size={20}
						/>
					</span>
					<h1 id="rr-title" ref={title} tabIndex={-1}>
						{pageTitle[page]}
					</h1>
				</div>
				<div className="rr-header-actions">
					{page !== 'reminder' && (
						<IconButton
							icon="refresh"
							label="Refresh preview"
							onClick={onRefresh}
							disabled={!canAct}
						/>
					)}
					<IconButton icon="close" label="Close rollover" onClick={onClose} />
				</div>
			</header>

			<div
				className="rr-scroll"
				ref={content}
				role="region"
				aria-label="Rollover content"
				tabIndex={0}
			>
				{error && (
					<State
						title={
							result
								? 'Couldn’t refresh the preview'
								: review
									? 'Couldn’t complete the action'
									: 'Couldn’t load rollover'
						}
						detail={error}
						icon="warning"
						warning
						role="alert"
					>
						<button
							type="button"
							className="rr-button rr-button--outline"
							onClick={onRefresh}
							disabled={!canAct}
						>
							Try again
						</button>
					</State>
				)}
				{loading && !review && (page !== 'reminder' || !reminder) && (
					<State title="Checking your tasks…" icon="clock" role="status" />
				)}
				{loading && review && (
					<div className="rr-visually-hidden" role="status">
						Refreshing rollover preview
					</div>
				)}
				{busy && (
					<div className="rr-visually-hidden" role="status">
						{progressText}
					</div>
				)}
				{page === 'preview' && (
					<>
						{result && (
							<RunFeedback result={result} refresh={onRefresh} disabled={!canAct} />
						)}
						{review && plan && (
							<>
								<div className={result || error ? 'rr-block' : undefined}>
									<Destination plan={plan} onOpen={onOpen} />
								</div>
								{plan.blocked ? (
									<State
										title="Rollover paused"
										detail={plan.blocked}
										icon="warning"
										warning
									>
										{plan.destination.kind === 'fixed' && (
											<button
												type="button"
												className="rr-button rr-button--outline"
												onClick={onResetDestination}
												disabled={!canAct}
											>
												Reset to Today
											</button>
										)}
									</State>
								) : count ? (
									<Tasks
										tasks={plan.tasks}
										keep={review.prefs.labs.keep}
										busy={!canAct}
										onOpen={onOpen}
										onDismiss={(id) => {
											title.current?.focus();
											onDismiss(id);
										}}
									/>
								) : (
									result?.outcome !== 'empty' &&
									result?.outcome !== 'success' && (
										<State
											title="Nothing to roll over"
											detail={
												plan.skipped.length
													? 'See skipped items for details.'
													: 'Tag a task or a project list with Omni to include it in rollover.'
											}
											icon="check"
										/>
									)
								)}
								{review.keepAtCapacity && (
									<State
										title="Keep until done is full"
										detail="New tasks follow the normal lookback until you complete a tracked task and run rollover again."
										icon="info"
									/>
								)}
								<Skips skipped={plan.skipped} onOpen={onOpen} />
								<RunStatus review={review} />
							</>
						)}
					</>
				)}
				{page === 'diagnostics' && (review || result || (!loading && !error)) && (
					<Diagnostics review={review} result={result} />
				)}
				{page === 'upcoming' && (review || (!loading && !error)) && (
					<Upcoming review={review} insertTarget={insertTarget} onOpen={onOpen} />
				)}
				{page === 'reminder' &&
					(reminder ? (
						<ReminderForm
							target={reminder}
							busy={!canAct}
							onOpen={onOpen}
							onRemind={onRemind}
						/>
					) : (
						!loading &&
						!error && (
							<State
								title="Choose a task to set a reminder"
								detail="Run Remind me on… while focused on an unfinished task."
								icon="bell"
							/>
						)
					))}
			</div>

			<footer
				className={`rr-footer${page === 'preview' && showUpcoming ? ' rr-footer--with-upcoming' : ''}`}
			>
				<nav className="rr-footer-nav" aria-label="Rollover views">
					{page === 'preview' ? (
						<button
							type="button"
							className="rr-button rr-button--subtle"
							onClick={() => setPage('diagnostics')}
						>
							Diagnostics
						</button>
					) : (
						<button
							type="button"
							className="rr-button rr-button--subtle"
							onClick={() => {
								setPage('preview');
								if (!review && canAct) onRefresh();
							}}
						>
							<Icon name="back" /> Preview
						</button>
					)}
					{page === 'preview' && showUpcoming && (
						<button
							type="button"
							className="rr-button rr-button--subtle"
							onClick={() => setPage('upcoming')}
						>
							Upcoming
						</button>
					)}
				</nav>
				<div className="rr-footer-actions">
					{page === 'preview' && completedDestination && (
						<button
							type="button"
							className="rr-button rr-button--primary"
							ref={openResult}
							disabled={!canAct}
							onClick={() => onOpen(completedDestination)}
						>
							{plan?.destination.kind === 'today'
								? 'Open Today’s Note'
								: 'Open document'}
							<Icon name="open" size={14} />
						</button>
					)}
					{page === 'preview' && count > 0 && !plan?.blocked && (
						<button
							type="button"
							className="rr-button rr-button--primary"
							disabled={!canAct || !!error}
							onClick={onRun}
						>
							{busy ? progressText : `Roll over ${taskCount(count)}`}
							<Icon name="move" size={14} />
						</button>
					)}
					{page === 'upcoming' &&
						showUpcoming &&
						insertTarget &&
						(review?.upcoming?.length ?? 0) > 0 && (
							<button
								type="button"
								className="rr-button rr-button--primary"
								onClick={onInsert}
								disabled={!canAct || !!error}
								title={`Insert upcoming view in ${insertTarget.title}`}
							>
								{busy ? 'Inserting…' : 'Insert upcoming view'}
							</button>
						)}
				</div>
			</footer>
		</section>
	);
}
