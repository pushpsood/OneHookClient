import { useAppStore } from '../../store/app-store';
import { useArchiveStore } from '../../store/archive-store';
import { UnarchiveRequestState } from '../../types';

// The member snapshot counts all actionable requests. A stale archive list must
// never override an explicit zero. Fall back to the list for older snapshots.
export function useLikesRequestCounts() {
  const pending = useAppStore(s => s.userState?.pending);
  const archives = useArchiveStore(s => s.list?.archives);
  const hooks = pending?.hookRequestsIn ?? 0;
  const incoming = pending?.archiveRequestsIn ??
    archives?.filter(a => a.requestState === UnarchiveRequestState.RECEIVED).length ?? 0;
  const outgoing = pending?.archiveRequestsOut ??
    archives?.filter(a => a.requestState === UnarchiveRequestState.SENT).length ?? 0;
  return { hooks, incoming, outgoing, total: hooks + incoming + outgoing };
}
