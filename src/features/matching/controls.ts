import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { MatchingControls, UpdateMatchingControlsRequest } from 'onehook-api-client';
import { sdkClient } from '../../api/sdk-client';
import { refreshUserStateInStore } from '../../hooks/use-api';
import { usePageVisible } from '../../hooks/use-page-visible';
import { useAppStore } from '../../store/app-store';
import { errorStatus } from '../../lib/api-errors';
import type { UserStateSnapshot } from '../../types';

type Receipt = MatchingControls & { receivedAt: number };
type ControlsAction = 'OPEN' | 'COMMIT';
export type MatchingSession = {
  controls?: Receipt;
  failed: boolean;
  checking: boolean;
  refresh: () => Promise<void>;
  save: (patch: UpdateMatchingControlsRequest) => Promise<void>;
  act: (matchId: string, action: ControlsAction) => Promise<void>;
};

const empty = async () => {};
export const MatchingContext = createContext<MatchingSession>({
  failed: false,
  checking: false,
  refresh: empty,
  save: empty,
  act: empty,
});
export const useMatching = () => useContext(MatchingContext);

export function blocksMatching(state?: UserStateSnapshot | null, controls?: MatchingControls) {
  return Boolean(
    controls?.enabled &&
    (controls.paused ||
      controls.reservedArchiveId ||
      controls.activeMatchId ||
      state?.activeConnections ||
      state?.hooks?.length ||
      state?.unarchiveReserved ||
      state?.selectionRequired)
  );
}

export function secondsRemaining(controls: Receipt, now = Date.now()) {
  return Math.max(
    0,
    (controls.commitment?.dueAt ?? 0) -
      controls.serverTime -
      Math.floor(Math.max(0, now - controls.receivedAt) / 1000)
  );
}

/** Member-scoped snapshots. Late reads never overwrite a newer action or another account. */
export function useMatchingSession(state?: UserStateSnapshot | null): MatchingSession {
  const member = state?.userId;
  const visible = usePageVisible();
  const [snapshot, setSnapshot] = useState<{ member: string; data?: Receipt; failed: boolean }>();
  const controls =
    snapshot?.member === member && snapshot?.data?.enabled ? snapshot.data : undefined;
  const revision = useRef(0);
  const registered = useRef<string | undefined>(undefined);
  const inFlight = useRef(0);
  const queued = useRef(false);
  const request = useCallback(
    async (operation: () => Promise<MatchingControls>, read = false) => {
      if (!member) return;
      if (read && inFlight.current) {
        queued.current = true;
        return;
      }
      const version = ++revision.current;
      if (!read) inFlight.current++;
      const valid = () =>
        version === revision.current && useAppStore.getState().userState?.userId === member;
      try {
        const response = await operation();
        if (!valid()) return;
        setSnapshot({ member, data: { ...response, receivedAt: Date.now() }, failed: false });
        const state = useAppStore.getState().userState;
        if (
          response.enabled &&
          ((state?.hooks?.[0]?.matchId ?? undefined) !== response.activeMatchId ||
            Boolean(state?.unarchiveReserved) !== Boolean(response.reservedArchiveId))
        ) {
          void refreshUserStateInStore();
        }
      } catch (err) {
        if (valid())
          setSnapshot((previous) => ({
            member,
            data: previous?.member === member ? previous.data : undefined,
            failed: !read || ![404, 405].includes(errorStatus(err) ?? 0),
          }));
        if (!read) throw err;
      } finally {
        if (!read && --inFlight.current === 0 && queued.current) {
          queued.current = false;
          if (useAppStore.getState().userState?.userId === member)
            void request(() => sdkClient.getMatchingControls({}), true);
        }
      }
    },
    [member]
  );
  const refresh = useCallback(async () => {
    await request(() => sdkClient.getMatchingControls({}), true);
  }, [request]);
  const save = useCallback(
    (patch: UpdateMatchingControlsRequest) =>
      request(() => sdkClient.updateMatchingControls(patch)),
    [request]
  );
  const act = useCallback(
    (matchId: string, action: ControlsAction) =>
      request(() => sdkClient.actOnCommitment({ matchId, action })),
    [request]
  );
  const active = state?.hooks?.[0]?.matchId;
  const reservation = state?.unarchiveReserved;
  useEffect(() => {
    if (!member || !visible) return;
    void refresh();
    const onReturn = () => void refresh();
    window.addEventListener('online', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      window.removeEventListener('online', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [member, visible, active, reservation, state?.matching?.status, refresh]);
  useEffect(() => {
    if (!member || registered.current === member || !controls || snapshot?.failed) return;
    registered.current = member;
    void save({ supportsCommitment: true }).catch(() => {
      registered.current = undefined;
    });
  }, [controls, member, save, snapshot?.failed]);
  const waiting = controls?.commitment?.outcome === 'WAITING';
  const failed = Boolean(member && snapshot?.member === member && snapshot.failed);
  useEffect(() => {
    if (!visible || (!controls && !failed)) return;
    const timer = window.setInterval(() => void refresh(), waiting ? 15000 : 60000);
    return () => window.clearInterval(timer);
  }, [visible, Boolean(controls), failed, waiting, refresh]);
  useEffect(() => {
    if (!visible || !waiting || !controls) return;
    const timer = window.setTimeout(
      () => void refresh(),
      Math.max(3000, secondsRemaining(controls) * 1000 + 1000)
    );
    return () => window.clearTimeout(timer);
  }, [visible, controls, waiting, refresh]);
  return {
    controls,
    failed,
    checking: Boolean(member && snapshot?.member !== member),
    refresh,
    save,
    act,
  };
}
