import React, { useCallback, useEffect, useState } from 'react';
import { Loader } from 'lucide-react';
import { AppealsApi } from '../../api/appeals';
import { ModalDialog } from '../common/ModalDialog';
import { SiteHeader } from '../common/SiteHeader';
import { SiteFooter } from '../common/SiteFooter';
import { Screen, UiElement, trackProps, trackScreenView } from '../../lib/analytics/analytics';
import { errorCode, errorMessage, errorStatus } from '../../lib/api-errors';
import {
  ACCOUNT_RESTRICTED_COPY as COPY,
  APPEAL_MAX_CHARS,
  APPEAL_MIN_CHARS,
  appealLength,
  formatAppealDate,
  formatRestrictedUntil,
  restrictionTelemetryValue,
  subjectFromKind,
  type AccountRestriction,
  type RestrictedState,
} from '../../lib/account-restricted';

/** GetAppealStatus, as the screen uses it. */
interface AppealStanding {
  state: RestrictedState;
  until?: number;
  canAppeal: boolean;
  nextAppealAt?: number;
  openAppeal: boolean;
  lastDecision?: string;
}

type View =
  /** No ticket: explain, and offer the code sign-in that yields one. */
  | { kind: 'no-ticket' }
  | { kind: 'loading' }
  | { kind: 'ready'; standing: AppealStanding }
  /** 401 APPEAL_TICKET_INVALID: back through the code. */
  | { kind: 'expired' }
  /** 409 NOT_RESTRICTED: the restriction was lifted. */
  | { kind: 'not-restricted' }
  | { kind: 'load-failed' };

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

/** A body field of a failed call (ApiError keeps the SDK exception, with the body's fields, as `details`). */
function detail(err: unknown, key: string): unknown {
  const details = (err as { details?: unknown } | null)?.details;
  const fromDetails = details && typeof details === 'object' ? (details as Record<string, unknown>)[key] : undefined;
  return fromDetails ?? (err as Record<string, unknown> | null)?.[key];
}

/**
 * The restricted screen (lib/account-restricted.ts): banned, suspended, or a ban-ledger number with no
 * account (`subjectKind` LEDGER). With a ticket it reads the appeal standing (GetAppealStatus) and shows the appeal form, the
 * open appeal, or when the next appeal can be sent, and (when an account exists) "Delete my data".
 * Without one, or once the ticket has expired, it sends the member through the code sign-in
 * (`onVerify`), which yields a new ticket.
 */
export function AccountRestricted({
  restriction,
  onVerify,
}: {
  restriction: AccountRestriction;
  onVerify: () => void;
}) {
  const { ticket } = restriction;
  const [view, setView] = useState<View>(ticket ? { kind: 'loading' } : { kind: 'no-ticket' });
  /**
   * A ban-ledger number with no account (appeal only): from `subjectKind` (the refusal's, then
   * GetAppealStatus's), or RequestDeletionWhileRestricted answering NO_ACCOUNT. Never from the ticket.
   */
  const [ledger, setLedger] = useState(restriction.subject === 'ledger');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    trackScreenView(Screen.ACCOUNT_RESTRICTED);
  }, []);

  /** A failure every appeal route can answer. True when it was handled. */
  const handledCommon = (err: unknown): boolean => {
    if (errorStatus(err) === 401 || errorCode(err) === 'APPEAL_TICKET_INVALID') {
      setConfirmOpen(false);
      setView({ kind: 'expired' });
      return true;
    }
    if (errorCode(err) === 'NOT_RESTRICTED') {
      setConfirmOpen(false);
      setView({ kind: 'not-restricted' });
      return true;
    }
    return false;
  };

  const load = useCallback(async () => {
    if (!ticket) return;
    setView({ kind: 'loading' });
    try {
      const out = await AppealsApi.status(ticket);
      // Absent from an older backend: keep what the refusal said (and NO_ACCOUNT on deletion still corrects it).
      const subject = subjectFromKind(out.subjectKind);
      if (subject) setLedger(subject === 'ledger');
      setView({
        kind: 'ready',
        standing: {
          state: out.state === 'SUSPENDED' ? 'SUSPENDED' : 'BANNED',
          until: num(out.until),
          canAppeal: out.canAppeal === true,
          nextAppealAt: num(out.nextAppealAt),
          openAppeal: out.openAppeal === true,
          lastDecision: out.lastDecision,
        },
      });
    } catch (err) {
      // handledCommon only sets state, so it need not be a dependency.
      if (!handledCommon(err)) setView({ kind: 'load-failed' });
    }
  }, [ticket]);

  useEffect(() => {
    void load();
  }, [load]);

  const standing = view.kind === 'ready' ? view.standing : null;
  const state = standing?.state ?? restriction.state;
  const until = standing?.until ?? restriction.until;
  const variant = { state, subject: ledger ? ('ledger' as const) : ('account' as const) };

  const title = ledger ? COPY.ledgerTitle : state === 'BANNED' ? COPY.bannedTitle : COPY.suspendedTitle;
  const body = ledger
    ? COPY.ledgerBody
    : state === 'BANNED'
      ? COPY.bannedBody
      : until
        ? COPY.suspendedBody(formatRestrictedUntil(until))
        : COPY.suspendedBodyNoDate;

  const updateStanding = (patch: Partial<AppealStanding>) =>
    setView((current) => (current.kind === 'ready' ? { kind: 'ready', standing: { ...current.standing, ...patch } } : current));

  const length = appealLength(message);
  const lengthOk = length >= APPEAL_MIN_CHARS && length <= APPEAL_MAX_CHARS;

  const submitAppeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket || sending) return;
    if (!lengthOk) {
      setFormError(COPY.appealTooShort);
      return;
    }
    setFormError(null);
    setSending(true);
    try {
      await AppealsApi.submit(ticket, message.trim());
      setSent(true);
      setMessage('');
    } catch (err) {
      if (handledCommon(err)) return;
      const code = errorCode(err);
      if (code === 'APPEAL_OPEN') {
        updateStanding({ openAppeal: true, canAppeal: false });
      } else if (code === 'APPEAL_TOO_SOON') {
        updateStanding({ canAppeal: false, nextAppealAt: num(detail(err, 'nextAppealAt')) });
      } else {
        setFormError(errorMessage(err, COPY.appealFailed));
      }
    } finally {
      setSending(false);
    }
  };

  const deleteData = async () => {
    if (!ticket || deleting) return;
    setDeleteError(null);
    setDeleting(true);
    try {
      await AppealsApi.deleteData(ticket);
      setConfirmOpen(false);
      setDeleted(true);
    } catch (err) {
      if (handledCommon(err)) return;
      setConfirmOpen(false);
      if (errorCode(err) === 'NO_ACCOUNT') {
        setLedger(true);
      } else {
        setDeleteError(errorMessage(err, COPY.deleteFailed));
      }
    } finally {
      setDeleting(false);
    }
  };

  const verifyButton = (label: string) => (
    <button
      type="button"
      onClick={onVerify}
      {...trackProps(UiElement.SHARED_ERROR_RECOVER, { value: 'retry', context: Screen.ACCOUNT_RESTRICTED })}
      className="w-full py-4 bg-accent text-white text-xs font-black uppercase tracking-[0.2em] rounded hover:opacity-90 transition-opacity"
    >
      {label}
    </button>
  );

  const renderAppeal = () => {
    if (!standing || deleted) return null;
    if (sent) {
      return (
        <p role="status" data-testid="appeal-sent" className="p-4 bg-surface-hover border border-border rounded text-sm text-text">
          {COPY.appealSent}
        </p>
      );
    }
    if (standing.openAppeal) {
      return (
        <p role="status" data-testid="appeal-open" className="p-4 bg-surface-hover border border-border rounded text-sm text-text">
          {COPY.appealOpen}
        </p>
      );
    }
    if (!standing.canAppeal) {
      if (!standing.nextAppealAt) return null;
      return (
        <div role="status" data-testid="appeal-too-soon" className="p-4 bg-surface-hover border border-border rounded text-sm text-text space-y-2">
          {standing.lastDecision === 'UPHELD' && <p>{COPY.lastAppealUpheld}</p>}
          <p>{COPY.appealTooSoon(formatAppealDate(standing.nextAppealAt))}</p>
        </div>
      );
    }
    return (
      <form onSubmit={submitAppeal} className="space-y-3" data-testid="appeal-form">
        <label htmlFor="appeal-message" className="block text-xs font-bold uppercase tracking-[0.2em] text-text-secondary">
          {COPY.appealLabel}
        </label>
        <textarea
          id="appeal-message"
          value={message}
          onChange={(e) => {
            setMessage(e.target.value);
            setFormError(null);
          }}
          rows={6}
          maxLength={APPEAL_MAX_CHARS * 2}
          aria-describedby="appeal-counter"
          className="w-full p-3 border border-border rounded text-sm bg-white text-text"
        />
        <div className="flex items-center justify-between gap-3">
          <span
            id="appeal-counter"
            data-testid="appeal-counter"
            className={`text-xs ${length > APPEAL_MAX_CHARS ? 'text-red-700' : 'text-text-secondary'}`}
          >
            {length}/{APPEAL_MAX_CHARS}
          </span>
          {formError && (
            <span role="alert" className="text-xs text-red-700">
              {formError}
            </span>
          )}
        </div>
        <button
          type="submit"
          disabled={sending || !lengthOk}
          aria-busy={sending}
          {...trackProps(UiElement.ACCOUNT_RESTRICTED_APPEAL_SUBMIT, { action: 'submit', value: restrictionTelemetryValue(variant) })}
          className="w-full py-4 bg-accent text-white text-xs font-black uppercase tracking-[0.2em] rounded hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
        >
          {sending && <Loader className="w-4 h-4 animate-spin" aria-hidden="true" />}
          {COPY.sendAppeal}
        </button>
      </form>
    );
  };

  const renderDelete = () => {
    if (!standing || ledger) return null;
    if (deleted) {
      return (
        <p role="status" data-testid="delete-done" className="p-4 bg-surface-hover border border-border rounded text-sm text-text">
          {COPY.deleteDone}
        </p>
      );
    }
    return (
      <div className="space-y-2">
        {deleteError && (
          <p role="alert" className="text-xs text-red-700">
            {deleteError}
          </p>
        )}
        <button
          type="button"
          onClick={() => setConfirmOpen(true)}
          {...trackProps(UiElement.ACCOUNT_RESTRICTED_DELETE_DATA)}
          className="w-full py-3 border border-red-200 text-red-700 text-xs font-bold uppercase tracking-[0.2em] rounded hover:bg-red-50 transition-colors"
        >
          {COPY.deleteData}
        </button>
      </div>
    );
  };

  return (
    <div className="min-h-dvh bg-bg flex flex-col">
      <SiteHeader />
      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-md space-y-6 bg-white border border-border p-5 sm:p-10 shadow-sm" data-testid="account-restricted">
          <div className="space-y-4 text-center">
            <h1 className="text-2xl sm:text-3xl font-serif italic tracking-tight">{title}</h1>
            <p className="text-sm text-text-secondary">{body}</p>
          </div>

          {view.kind === 'no-ticket' &&
            verifyButton(restriction.source === 'session' ? COPY.verifyNumber : COPY.verifyNumberAgain)}

          {view.kind === 'loading' && (
            <div className="flex justify-center" aria-busy="true">
              <Loader className="w-5 h-5 animate-spin text-text-secondary" aria-hidden="true" />
            </div>
          )}

          {view.kind === 'expired' && (
            <>
              <p role="status" data-testid="ticket-expired" className="text-sm text-text text-center">
                {COPY.ticketExpired}
              </p>
              {verifyButton(COPY.verifyNumberAgain)}
            </>
          )}

          {view.kind === 'not-restricted' && (
            <>
              <p role="status" data-testid="not-restricted" className="text-sm text-text text-center">
                {COPY.notRestricted}
              </p>
              {verifyButton(COPY.signInAgain)}
            </>
          )}

          {view.kind === 'load-failed' && (
            <>
              <p role="alert" className="text-sm text-red-700 text-center">
                {COPY.loadFailed}
              </p>
              <button
                type="button"
                onClick={() => void load()}
                {...trackProps(UiElement.SHARED_ERROR_RECOVER, { value: 'retry', context: Screen.ACCOUNT_RESTRICTED })}
                className="w-full py-3 border border-border text-text text-xs font-bold uppercase tracking-[0.2em] rounded hover:bg-surface-hover transition-colors"
              >
                {COPY.tryAgain}
              </button>
            </>
          )}

          {renderAppeal()}
          {renderDelete()}
        </div>
      </main>
      <SiteFooter compact />

      <ModalDialog
        open={confirmOpen}
        onClose={() => !deleting && setConfirmOpen(false)}
        labelledBy="delete-data-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
        testId="delete-data-confirm"
      >
        <h2 id="delete-data-title" className="text-sm font-semibold text-text">
          {COPY.deleteData}
        </h2>
        <p className="text-xs text-text-secondary leading-relaxed">
          {state === 'BANNED' ? COPY.deleteConfirmBanned : COPY.deleteConfirmSuspended}
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmOpen(false)}
            disabled={deleting}
            {...trackProps(UiElement.ACCOUNT_RESTRICTED_DELETE_DATA_CONFIRM, { action: 'dismiss' })}
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-50"
          >
            {COPY.cancel}
          </button>
          <button
            type="button"
            onClick={() => void deleteData()}
            disabled={deleting}
            aria-busy={deleting}
            {...trackProps(UiElement.ACCOUNT_RESTRICTED_DELETE_DATA_CONFIRM, { action: 'submit' })}
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-2"
          >
            {deleting && <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {COPY.deleteData}
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}
