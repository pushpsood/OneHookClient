import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { HOOK_REQUEST_SENT_CONFIRMATION, StateApi } from '../../api/state';
import { ModalDialog } from '../../components/common/ModalDialog';
import { useToast } from '../../components/common/Toast';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { errorCode } from '../../lib/api-errors';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import type { HookRequestItem } from '../../types';
import { DAILY_HOOK_REQUEST_LIMIT, HOOK_COPY, sendRequestErrorCopy } from './hook-copy';

type Review = { handle: string; previous?: HookRequestItem };
const sameHandle = (handle: string, previous?: HookRequestItem) =>
  previous?.toUsername?.toLowerCase() === handle.toLowerCase();

/** A single entry point for username sends. Only the exact receipt reviewed by the user may be replaced. */
export function AddByUsernameModal({
  onClose,
  onSent,
  onManageSent,
}: {
  key?: string;
  onClose: () => void;
  onSent: () => void;
  onManageSent: () => void;
}) {
  const { showToast } = useToast();
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<Review>();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function latest() {
    const { requests } = await StateApi.listOutgoingRequests();
    const previous = requests[0];
    if (requests.length > 1 || (previous && (!previous.requestId || !previous.toUsername))) {
      throw new Error('Cannot confirm the current request.');
    }
    return previous;
  }

  async function submit() {
    const handle = review?.handle ?? username.trim().replace(/^@/, '');
    if (!handle || busy) return;
    setBusy(true);
    setError('');
    let checking = !review;
    try {
      const previous = review ? review.previous : await latest();
      if (!active.current) return;
      checking = false;
      if (!sameHandle(handle, previous)) {
        if (previous && !review) {
          setReview({ handle, previous });
          return;
        }
        if (previous) await StateApi.sendHookRequest(handle, previous.requestId);
        else await StateApi.sendHookRequest(handle);
      }
      if (!active.current) return;
      // The receipt and confirmation are independent of delivery and recipient actions.
      showToast(HOOK_REQUEST_SENT_CONFIRMATION, 'success');
      onSent();
      onClose();
    } catch (err) {
      if (!active.current) return;
      setReview(undefined);
      if (!checking && errorCode(err) === 'HOOK_REQUEST_CHANGED') {
        // A different device changed or withdrew the last request. Even an empty list needs
        // a fresh decision here. Do not retry the write in this catch block.
        try {
          const previous = await latest();
          if (!active.current) return;
          setReview({ handle, previous });
          setError(HOOK_COPY.requestChanged);
          return;
        } catch {
          checking = true;
        }
      }
      if (active.current)
        setError(
          checking
            ? 'Couldn’t check your last request. Please try again.'
            : sendRequestErrorCopy(err)
        );
    } finally {
      if (active.current) setBusy(false);
    }
  }

  const close = () => {
    if (!busy) onClose();
  };
  const replacing = review?.previous && !sameHandle(review.handle, review.previous);
  return (
    <ModalDialog open onClose={close} labelledBy="add-username-title" className="max-w-md">
      <div className="space-y-5 p-5 sm:p-7 text-text">
        <div className="flex items-center justify-between gap-3">
          <h3 id="add-username-title" className="text-xl font-bold">
            {replacing
              ? 'Replace your last request?'
              : review
                ? 'Review request'
                : 'Add by username'}
          </h3>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            {...trackProps(UiElement.CHAT_ADD_HOOK_OPEN, { action: 'dismiss' })}
            className={ICON_SECTION.modalHeader.button}
            aria-label="Close"
          >
            <X className={ICON_SECTION.modalHeader.icon} />
          </button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-text-secondary">
            {error}
          </p>
        )}
        {review ? (
          <p className="text-sm leading-relaxed break-words">
            {replacing ? (
              <>
                Sending a request to <strong>@{review.handle}</strong> will withdraw your request to{' '}
                <strong>@{review.previous?.toUsername}</strong>.
              </>
            ) : review.previous ? (
              <>
                Your last request was already sent to <strong>@{review.handle}</strong>.
              </>
            ) : (
              <>
                You have no current request. Send a request to <strong>@{review.handle}</strong>?
              </>
            )}
          </p>
        ) : (
          <>
            <p id="add-by-username-help" className="text-sm text-text-secondary leading-relaxed">
              You can have one outgoing request at a time and send up to {DAILY_HOOK_REQUEST_LIMIT}{' '}
              per UTC day. If they accept, you can chat.{' '}
              <button
                type="button"
                disabled={busy}
                onClick={onManageSent}
                {...trackProps(UiElement.CHAT_REQUESTS_OPEN)}
                className="font-semibold text-ig-blue hover:underline disabled:opacity-40"
              >
                View requests
              </button>
            </p>
            <input
              type="text"
              autoFocus
              disabled={busy}
              aria-label="Username"
              aria-describedby="add-by-username-help"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={username}
              onChange={(event) => {
                setUsername(event.target.value);
                setError('');
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submit();
              }}
              placeholder="@username"
              className="w-full p-3 border border-border text-sm bg-surface text-text rounded-xl outline-none focus:border-accent"
            />
          </>
        )}
        <div className="flex items-center gap-4">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (review) {
                setReview(undefined);
                setError('');
              } else close();
            }}
            {...trackProps(UiElement.CHAT_ADD_HOOK_OPEN, { action: 'dismiss' })}
            className="flex-1 py-3 border border-border text-xs font-semibold rounded-xl hover:bg-surface-hover transition-colors text-text cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || !username.trim().replace(/^@/, '')}
            {...trackProps(UiElement.DISCOVER_ADD_HOOK_SUBMIT)}
            aria-busy={busy}
            className="flex-1 py-3 bg-accent text-bg text-xs font-semibold rounded-xl hover:opacity-90 transition-opacity disabled:opacity-30 disabled:aria-busy:opacity-100 flex items-center justify-center gap-2 cursor-pointer"
          >
            {busy ? (
              <LoadingSpinner size="sm" surface="inverse" />
            ) : replacing ? (
              'Replace request'
            ) : review?.previous ? (
              'Done'
            ) : (
              'Send request'
            )}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
