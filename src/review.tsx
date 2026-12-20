import { AppEvents, renderWidget, usePlugin, type WidgetLocation } from '@remnote/plugin-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Action, PopupContext, Request, Response } from './messages';
import { ReviewPanel } from './ui/ReviewPanel';

function ReviewWidget() {
	const plugin = usePlugin();
	const [context, setContext] = useState<PopupContext>();
	const [response, setResponse] = useState<Partial<Response>>({});
	const [pending, setPending] = useState<Action['kind']>();
	const request = useRef<{ id: string; timer: number; fail: () => void }>();
	const close = useCallback(() => void plugin.widget.closePopup(), [plugin]);
	const send = useCallback(
		(action: Action) => {
			if (request.current) return;
			const id = crypto.getRandomValues(new Uint32Array(3)).join('-');
			const fail = () => {
				if (request.current?.id !== id) return;
				window.clearTimeout(request.current.timer);
				request.current = undefined;
				setPending(undefined);
				setResponse((previous) => ({
					review: previous.review,
					error: 'RemNote didn’t respond. Refresh to check the latest tasks before retrying.',
				}));
			};
			request.current = { id, timer: window.setTimeout(fail, 120_000), fail };
			setPending(action.kind);
			setResponse((previous) => ({ review: previous.review }));
			void plugin.messaging
				.broadcast({ type: 'rollover-request', id, action } satisfies Request)
				.catch(fail);
		},
		[plugin]
	);
	useEffect(() => {
		let live = true;
		const receive = ({ message }: { message?: Response }) => {
			if (
				!live ||
				!request.current ||
				message?.type !== 'rollover-response' ||
				request.current.id !== message.id
			)
				return;
			window.clearTimeout(request.current.timer);
			if (message.progress) {
				// A long outline can legitimately take longer than the idle timeout.
				request.current.timer = window.setTimeout(request.current.fail, 120_000);
				setResponse((previous) => ({ ...previous, progress: message.progress }));
				return;
			}
			request.current = undefined;
			if (message.close) return close();
			setResponse((previous) => ({ ...message, review: message.review ?? previous.review }));
			setPending(undefined);
		};
		plugin.event.addListener(AppEvents.MessageBroadcast, undefined, receive);
		void plugin.widget
			.getWidgetContext<WidgetLocation.Popup>()
			.then(({ contextData }) => {
				if (!live) return;
				setContext(contextData ?? {});
				if (contextData?.initialPage !== 'reminder') send({ kind: 'preview' });
			})
			.catch(() => {
				if (!live) return;
				setContext({});
				setResponse({ error: 'Close and reopen rollover to reconnect to RemNote.' });
			});
		return () => {
			live = false;
			plugin.event.removeListener(AppEvents.MessageBroadcast, undefined, receive);
			window.clearTimeout(request.current?.timer);
			request.current = undefined;
		};
	}, [plugin, send, close]);

	async function open(id: string) {
		try {
			const rem = await plugin.rem.findOne(id);
			if (!rem) throw new Error();
			await plugin.window.openRem(rem);
			close();
		} catch {
			setResponse((previous) => ({
				review: previous.review,
				error: 'This item could not be opened. Refresh to check for changes.',
			}));
		}
	}
	if (!context) return null;
	const { review } = response;
	return (
		<ReviewPanel
			{...context}
			review={review}
			error={response.error}
			result={response.result}
			progress={response.progress}
			loading={pending === 'preview'}
			busy={!!pending && pending !== 'preview'}
			onRefresh={() => send({ kind: 'preview' })}
			onRun={() => review && send({ kind: 'rollover', expected: review.plan })}
			onOpen={open}
			onClose={close}
			onInsert={() =>
				context.insertTarget &&
				review?.upcoming &&
				send({
					kind: 'insert',
					destinationId: context.insertTarget.id,
					tasks: review.upcoming,
				})
			}
			onDismiss={(id) => send({ kind: 'dismiss', id })}
			onRemind={(id, day) => send({ kind: 'remind', id, day })}
			onResetDestination={() => send({ kind: 'reset' })}
		/>
	);
}

renderWidget(ReviewWidget);
