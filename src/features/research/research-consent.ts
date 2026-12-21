/**
 * Research consent state shared by the Settings card (ResearchConsentCard) and the one-time ask after
 * onboarding (ResearchConsentAsk). Consent is opt-in and off by default: nothing here grants on the
 * member's behalf, and granting always names the version and text hash the member was shown.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CONSENT_VERSION_MISMATCH, ResearchConsentApi, type ResearchConsent } from '../../api/research-consent';
import { errorCode, errorMessage, errorStatus } from '../../lib/api-errors';

export const RESEARCH_CONSENT_COPY = {
  section: 'Research',
  toggle: 'Help improve OneHook',
  on: 'On',
  off: 'Off',
  onSince: (date: string) => `On since ${date}`,
  olderVersion: 'You agreed to an earlier version of this text.',
  readMore: 'Read more',
  readLess: 'Read less',
  privacyLink: 'Privacy policy: research and model training',
  confirmTitle: 'Turn off research sharing?',
  confirmMessage: 'Your research data will be deleted.',
  confirmCancel: 'Cancel',
  confirmSubmit: 'Turn off',
  textChanged: 'The research consent text has changed. Please read the updated text below before turning this on.',
  loadFailed: 'We couldn\u2019t load your research setting.',
  saveFailed: 'We couldn\u2019t update your research setting. Please try again.',
  turnedOn: 'Research sharing is on. Thank you.',
  turnedOff: 'Research sharing is off. Your research data will be deleted.',
  askTitle: 'Help improve OneHook?',
  askIntro: 'This is optional and off unless you agree. You can turn it off any time in Settings.',
  askAgree: 'I agree',
  askNotNow: 'Not now',
  askClose: 'Close',
} as const;

/** What a save did: saved, the text changed (refetched; the member must read it again), or failed. */
export type SaveOutcome = { kind: 'saved'; consent: ResearchConsent } | { kind: 'text_changed' } | { kind: 'failed'; message: string };

const isVersionMismatch = (err: unknown) => errorStatus(err) === 409 && errorCode(err) === CONSENT_VERSION_MISMATCH;

/** Formats a grant time for "On since …" (empty when unknown). */
export function formatGrantedAt(ms: number | null): string {
  if (ms == null) return '';
  try {
    return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

/**
 * Loads the member's consent once and exposes grant / withdraw.
 *
 * - Grant sends the current version + hash. On 409 CONSENT_VERSION_MISMATCH it refetches so the new
 *   text is shown, and does NOT retry: the member has to read the new text and agree again.
 * - Withdraw sends `granted: false`. On 409 it refetches and retries once with the new version, so
 *   turning research off never gets stuck on a text change.
 */
export function useResearchConsent(options: { enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const [consent, setConsent] = useState<ResearchConsent | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async (): Promise<ResearchConsent | null> => {
    setLoading(true);
    setLoadError(null);
    try {
      const c = await ResearchConsentApi.get();
      if (alive.current) setConsent(c);
      return c;
    } catch (err) {
      if (alive.current) setLoadError(errorMessage(err, RESEARCH_CONSENT_COPY.loadFailed));
      return null;
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    if (enabled) void load();
    return () => {
      alive.current = false;
    };
  }, [enabled, load]);

  const save = useCallback(
    async (granted: boolean): Promise<SaveOutcome> => {
      const shown = consent;
      if (!shown) return { kind: 'failed', message: RESEARCH_CONSENT_COPY.saveFailed };
      setSaving(true);
      try {
        const put = (c: ResearchConsent) =>
          ResearchConsentApi.put({ granted, version: c.currentVersion, textHash: c.textHash });
        try {
          const saved = await put(shown);
          if (alive.current) setConsent(saved);
          return { kind: 'saved', consent: saved };
        } catch (err) {
          if (!isVersionMismatch(err)) throw err;
          const fresh = await ResearchConsentApi.get();
          if (alive.current) setConsent(fresh);
          if (granted) return { kind: 'text_changed' };
          const saved = await put(fresh);
          if (alive.current) setConsent(saved);
          return { kind: 'saved', consent: saved };
        }
      } catch (err) {
        return { kind: 'failed', message: errorMessage(err, RESEARCH_CONSENT_COPY.saveFailed) };
      } finally {
        if (alive.current) setSaving(false);
      }
    },
    [consent]
  );

  return { consent, loading, loadError, saving, reload: load, save };
}

/**
 * In-memory guard: the asks shown in this page session, keyed by account and version. The account's
 * `askedVersion` on the server is the record; this only stops a refetch or remount from showing the
 * ask again while the POST that records it is still in flight (or failed).
 */
const askedThisSession = new Set<string>();
const askKey = (userId: string, version: string) => `${userId}\u0000${version}`;

export function wasResearchAskShownThisSession(userId: string, version: string): boolean {
  return askedThisSession.has(askKey(userId, version));
}

export function markResearchAskShownThisSession(userId: string, version: string): void {
  askedThisSession.add(askKey(userId, version));
}

/** Tests only: forget the asks shown in this session. */
export function resetResearchAskSessionGuard(): void {
  askedThisSession.clear();
}

/** What recording the ask did: recorded, the version is no longer current (409), or failed twice. */
export type AskRecordOutcome = 'recorded' | 'version_mismatch' | 'failed';

/**
 * Records on the account that the ask was shown for `version`: POST …/asked, retried once after
 * `retryDelayMs` on any error other than 409 CONSENT_VERSION_MISMATCH. Never throws; callers fire
 * and forget (the ask is never blocked on it).
 */
export async function recordResearchAsked(version: string, options: { retryDelayMs?: number } = {}): Promise<AskRecordOutcome> {
  const retryDelayMs = options.retryDelayMs ?? 1500;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await ResearchConsentApi.markAsked(version);
      return 'recorded';
    } catch (err) {
      if (isVersionMismatch(err)) return 'version_mismatch';
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
  return 'failed';
}
