import { useAppStore } from '../../store/app-store';
import { useArchiveStore } from '../../store/archive-store';
import { UnarchiveRequestState } from '../../types';

// The member snapshot counts all actionable requests. A stale archive list must
// never override an explicit zero. Fall back to the list for older snapshots.
export function useLikesRequestCounts() {
  const pending = useAppStore(s => s.userState?.pending);
  const archives = useArchiveStore(s => s.list?.archives);
  const hooks = pending?.hookRequestsIn ?? 0;
  // The sender's receipt occupies one slot. It is not an incoming notification.
  const sentHooks = (pending?.hookRequestsOut ?? 0) > 0 ? 1 : 0;
  const incoming = pending?.archiveRequestsIn ??
    archives?.filter(a => a.requestState === UnarchiveRequestState.RECEIVED).length ?? 0;
  const sentResume = pending?.archiveRequestsOut ?? archives?.some(a => a.requestState === UnarchiveRequestState.SENT);
  const outgoing = sentResume ? 1 : 0;
  return { hooks, sentHooks, incoming, outgoing, total: hooks + incoming + outgoing };
}
