import { useEffect, useState } from 'react';
import { Loader, X } from 'lucide-react';
import { useToast } from '../../components/common/Toast';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import type { ResearchConsent } from '../../api/research-consent';
import {
  RESEARCH_CONSENT_COPY as COPY,
  markResearchAskShownThisSession,
  recordResearchAsked,
  useResearchConsent,
  wasResearchAskShownThisSession,
} from './research-consent';

/**
 * Whether the ask applies: consent known, not already given for the version in force, not yet shown
 * to this account for that version (`askedVersion`), and not already shown in this session.
 */
export function shouldAskForResearch(userId: string, consent: ResearchConsent | null): boolean {
  if (!userId || !consent || !consent.currentVersion) return false;
  if (consent.granted && consent.version === consent.currentVersion) return false;
  if (consent.askedVersion === consent.currentVersion) return false;
  return !wasResearchAskShownThisSession(userId, consent.currentVersion);
}

/**
 * One-time, non-blocking ask to join research, shown in the app once onboarding is finished (the app
 * shell renders only for onboarded members). Shown at most once per account per consent version: as
 * soon as it is shown it is recorded on the account (POST …/asked, fire and forget, one retry), and an
 * in-memory guard covers this session while that is in flight. It is a small panel, not a modal: the
 * app stays usable behind it, and a failed load shows nothing. Nothing is pre-selected: only "I agree"
 * grants; "Not now" and Close change nothing.
 */
export function ResearchConsentAsk({ userId }: { userId: string }) {
  const { showToast } = useToast();
  const { consent, saving, save, reload } = useResearchConsent({ enabled: Boolean(userId) });
  const [open, setOpen] = useState(false);
  const [decided, setDecided] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (decided || open || !consent) return;
    if (shouldAskForResearch(userId, consent)) setOpen(true);
    setDecided(true);
  }, [consent, decided, open, userId]);

  // Record every version the open ask shows (a 409 refetch can swap in a newer text while it is open).
  // Once per account and version per session; on 409 the version moved on, so refetch: an open ask
  // shows the new text (and records it), a closed one stays closed.
  const shownVersion = open ? consent?.currentVersion : undefined;
  useEffect(() => {
    if (!shownVersion || wasResearchAskShownThisSession(userId, shownVersion)) return;
    markResearchAskShownThisSession(userId, shownVersion);
    void recordResearchAsked(shownVersion).then((out) => {
      if (out === 'version_mismatch') void reload();
    });
  }, [shownVersion, userId, reload]);

  if (!open || !consent) return null;

  const notNow = () => setOpen(false);

  const agree = async () => {
    setNotice(null);
    const out = await save(true);
    if (out.kind === 'saved') {
      setOpen(false);
      showToast(COPY.turnedOn, 'success');
    } else if (out.kind === 'text_changed') {
      setNotice(COPY.textChanged);
    } else {
      setNotice(out.message);
    }
  };

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby="research-ask-title"
      data-testid="research-consent-ask"
      className="fixed z-40 bottom-4 right-4 left-4 sm:left-auto sm:w-[26rem] max-h-[70dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 space-y-3 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 id="research-ask-title" className="text-sm font-semibold text-text">
          {COPY.askTitle}
        </h2>
        <button
          type="button"
          onClick={notNow}
          aria-label={COPY.askClose}
          disabled={saving}
          {...trackProps(UiElement.ONBOARDING_RESEARCH_CONSENT_ASK, { action: 'dismiss' })}
          className="p-1 rounded-lg text-text-secondary hover:bg-surface-hover disabled:opacity-50"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      <p className="text-xs text-text-secondary">{COPY.askIntro}</p>
      {notice && (
        <p role="status" className="text-xs font-medium text-amber-600">
          {notice}
        </p>
      )}
      {/* The full text; the panel itself scrolls when it is long. */}
      <p className="text-xs leading-relaxed text-text whitespace-pre-line" data-testid="research-ask-text">
        {consent.text}
      </p>
      <a
        href={consent.privacyPolicyUrl}
        target="_blank"
        rel="noopener noreferrer"
        {...trackProps(UiElement.SETTINGS_RESEARCH_PRIVACY_LINK)}
        className="inline-block text-xs font-medium text-accent underline"
      >
        {COPY.privacyLink}
      </a>
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={notNow}
          disabled={saving}
          {...trackProps(UiElement.ONBOARDING_RESEARCH_CONSENT_ASK, { action: 'submit', value: 'not_now' })}
          className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-50"
        >
          {COPY.askNotNow}
        </button>
        <button
          type="button"
          onClick={() => void agree()}
          disabled={saving}
          aria-busy={saving}
          {...trackProps(UiElement.ONBOARDING_RESEARCH_CONSENT_ASK, { action: 'submit', value: 'agree' })}
          className="px-4 py-2 bg-accent text-bg rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-2"
        >
          {saving && <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
          {COPY.askAgree}
        </button>
      </div>
    </section>
  );
}
