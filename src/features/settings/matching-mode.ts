/**
 * Turning matching on and off (docs/chat-only-profiles.md §7.7, §7.9, §7.10).
 *
 *  - On: the member builds a matching profile (`PUT /profile/matching`, a DRAFT), then
 *    `POST /state/matching/enable`. State checks the profile with Profile first and answers 409
 *    MATCHING_PROFILE_INCOMPLETE with `gaps` when something is missing.
 *  - Off: `POST /state/matching/disable {confirm: "ERASE_MATCHING"}` → 202 ERASING. Everything Matching
 *    holds about the member is erased; hooks, chats, blocks and requests are kept in State, and come
 *    back into discovery if the member turns matching on again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { PreferencesApi } from '../../api/preferences';
import { StateApi } from '../../api/state';
import { errorCode, errorGaps, errorStatus } from '../../lib/api-errors';

/** What Profile's readiness check can report missing (ProfileConstants GAP_*; State's NO_MATCHING_PROFILE). */
const GAP_COPY: Record<string, string> = {
  PHOTOS: 'Add at least 3 photos to your matching profile.',
  GENDER: 'Choose your gender.',
  INTERESTED_IN: 'Choose who you are interested in.',
  DISPLAY_NAME: 'Your display name is under review. Try turning on matching again shortly.',
  NO_CHAT_PROFILE: 'Finish your chat profile first.',
  NO_MATCHING_PROFILE: 'Create your matching profile first.',
};

export function gapCopy(gap: string): string {
  return GAP_COPY[gap] ?? 'Finish your matching profile.';
}

export const MATCHING_COPY = {
  offTitle: 'Matching is off',
  offBody:
    'You use OneHook for chats only. Turn matching on to build a matching profile and find someone new in Discover.',
  onTitle: 'Matching is on',
  onBody: 'You appear in Discover while you have a free hook slot.',
  erasingTitle: 'Turning matching off',
  erasingBody: 'Your matching data is being removed. This usually takes a few minutes; your chats are not affected.',
  disableDialogTitle: 'Turn matching off?',
  disableDialogBody:
    'Your matching profile, photos, likes, roses and discovery data will be erased. Your current hook, chat, commitment deadline, blocks and connection history stay in place. Turning matching back on requires a new profile and won’t restore erased likes.',
  disableConfirm: 'Turn off and erase',
  erasingConflict: 'Your matching data is still being removed. Try again in a few minutes.',
} as const;

/** Copy for the matching-profile draft clock (R25). Epoch seconds in. */
export function draftNotice(draftExpiresAt: number | undefined, locale?: string): string {
  const base =
    'Draft: nobody can see it until you turn matching on. A draft is removed after 30 days without changes; we remind you 3 days before.';
  if (!draftExpiresAt) return base;
  const day = new Date(draftExpiresAt * 1000).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  return `${base} Edit it before ${day} to keep it.`;
}

export type EnableResult =
  | { ok: true }
  | { ok: false; gaps: string[]; message: string };

/** Interprets a failed enable: gaps to fix, or a message. Pure, for tests. */
export function enableFailure(err: unknown): { gaps: string[]; message: string } {
  const code = errorCode(err);
  if (errorStatus(err) === 409 && code === 'MATCHING_PROFILE_INCOMPLETE') {
    const gaps = errorGaps(err);
    return { gaps, message: 'Your matching profile needs a few more things.' };
  }
  if (code === 'MATCHING_ERASING') return { gaps: [], message: MATCHING_COPY.erasingConflict };
  if (code === 'NOT_READY') return { gaps: [], message: 'Finish setting up your profile first.' };
  return { gaps: [], message: "We couldn't turn matching on. Please try again." };
}

type Readiness = 'CHECKING' | 'PREPARING' | 'READY' | 'PAUSED' | 'STALE' | 'ERROR';

// Scope each check to a visible screen and to this activation. Only PREPARING schedules
// further work. An explicit retry is a single probe, even after the first budget is spent.
export function useMatchingReadiness(
  userId: string | undefined,
  generation: number | undefined,
  screen: 'DISCOVERY' | 'LIKES' | undefined,
  paused: boolean
) {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  const key = visible && userId && screen && generation != null
    ? JSON.stringify([userId, generation, screen, paused]) : '';
  const [observed, setObserved] = useState({ key: '', status: 'CHECKING' as Readiness });
  const cancel = useRef<() => void>(() => {});
  const check = useCallback((manual: boolean) => {
    cancel.current();
    setObserved({ key, status: 'CHECKING' });
    if (!key) return;
    const controller = new AbortController();
    const { signal } = controller;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      controller.abort();
    };
    cancel.current = stop;
    async function probe(attempt: number) {
      if (signal.aborted) return;
      timer = setTimeout(() => {
        stop();
        setObserved({ key, status: 'ERROR' });
      }, 10_000);
      try {
        const result = await PreferencesApi.activation(signal);
        if (signal.aborted) return;
        clearTimeout(timer);
        if (result.generation !== generation) return setObserved({ key, status: 'STALE' });
        if (result.status === 'PREPARING') {
          const next = [2000, 5000][attempt];
          if (!manual && next !== undefined) {
            timer = setTimeout(() => void probe(attempt + 1), Math.max(0, started + next - Date.now()));
            return;
          }
          return setObserved({ key, status: 'PREPARING' });
        }
        const status = result.status === 'READY' && result.discoveryAvailable === true ? 'READY'
          : result.status === 'PAUSED' && result.discoveryAvailable === false ? 'PAUSED' : 'STALE';
        setObserved({ key, status });
      } catch {
        clearTimeout(timer);
        if (!signal.aborted) setObserved({ key, status: 'ERROR' });
      }
    }
    void probe(0);
  }, [key, generation]);
  useEffect(() => {
    check(false);
    return () => cancel.current();
  }, [check]);
  const status = key && observed.key === key ? observed.status : 'CHECKING';
  return {
    status,
    synced: status === 'READY' || status === 'PAUSED',
    retry: () => check(true),
    invalidate: () => {
      cancel.current();
      setObserved({ key, status: 'STALE' });
    },
  };
}

export function useMatchingMode(userId: string, onChanged: () => Promise<void> | void) {
  const activation = useRef<AbortController | null>(null);
  const acceptedGeneration = useRef<number | null>(null);
  useEffect(() => () => {
    activation.current?.abort();
    acceptedGeneration.current = null;
  }, [userId]);
  const [busy, setBusy] = useState(false);
  const [gaps, setGaps] = useState<string[]>([]);

  const enable = useCallback(async (editToken?: string): Promise<EnableResult> => {
    const pending = { ok: false as const, gaps: [], message: 'Matching setup is still syncing. Check your profile again shortly.' };
    if (activation.current) return pending;
    const controller = new AbortController();
    activation.current = controller;
    setBusy(true);
    let accepted = false;
    try {
      const result = acceptedGeneration.current === null
        ? await StateApi.enableMatching(editToken)
        : { status: 'ON', generation: acceptedGeneration.current };
      if (controller.signal.aborted) return pending;
      accepted = true;
      if (result.status === 'ON') acceptedGeneration.current = result.generation;
      setGaps([]);
      // State owns the mutation. Rendering Discovery is a separate, on-demand decision.
      if (result.status !== 'ON') return pending;
      await onChanged();
      if (controller.signal.aborted) return pending;
      acceptedGeneration.current = null;
      return { ok: true };
    } catch (err) {
      if (controller.signal.aborted) return pending;
      if (accepted) return { ...pending, message: "We couldn't confirm your matching settings. Refresh your profile before trying again." };
      const failure = enableFailure(err);
      setGaps(failure.gaps);
      return { ok: false, ...failure };
    } finally {
      activation.current = null;
      setBusy(false);
    }
  }, [userId, onChanged]);

  const disable = useCallback(async (): Promise<boolean> => {
    activation.current?.abort();
    acceptedGeneration.current = null;
    setBusy(true);
    try {
      await StateApi.disableMatching();
      setGaps([]);
      await onChanged();
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  }, [onChanged]);

  return { busy, gaps, enable, disable };
}
