import { useAppStore } from '../../store/app-store';
import { useArchiveStore } from '../../store/archive-store';
import { UnarchiveRequestState } from '../../types';

// The archive list and the member snapshot can describe the same resume requests.
// Use one count per category for both the Likes summary and the navigation badge.
export function useLikesRequestCounts() {
  const pending = useAppStore(s => s.userState?.pending);
  const listed = useArchiveStore(s =>
    s.list?.archives?.filter(a => a.requestState === UnarchiveRequestState.RECEIVED).length ?? 0
  );
  const hooks = pending?.hookRequestsIn ?? 0;
  const incoming = Math.max(pending?.archiveRequestsIn ?? 0, listed);
  const outgoing = pending?.archiveRequestsOut ?? 0;
  return { hooks, incoming, outgoing, total: hooks + incoming + outgoing };
}
