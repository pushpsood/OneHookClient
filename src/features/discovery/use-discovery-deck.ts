import { useMemo, useState } from 'react';
import type { DiscoveryCandidate } from '../../types';

/**
 * Keep decisions above the tab views so returning from Messages or Likes cannot resurrect a card.
 * The server still owns ranking. Undo only restores a pass still present in this deck.
 */
export function useDiscoveryDeck(candidates: DiscoveryCandidate[]) {
  const [decisions, setDecisions] = useState(() => new Map<string, 'pass' | 'like'>());
  const candidate = candidates.find(({ id }) => !decisions.has(id));
  const lastPass = useMemo(() => {
    const ids = new Set(candidates.map((c) => c.id));
    let last: string | undefined;
    for (const [id, kind] of decisions) {
      if (kind === 'pass' && ids.has(id)) last = id;
    }
    return last;
  }, [candidates, decisions]);

  function recordDecision(id: string, kind: 'pass' | 'like') {
    setDecisions((previous) => new Map(previous).set(id, kind));
  }

  function undoPass() {
    if (!lastPass) return;
    setDecisions((previous) => {
      const next = new Map(previous);
      next.delete(lastPass);
      return next;
    });
  }

  const next = candidates.find(({ id }) => id !== candidate?.id && !decisions.has(id));
  return { candidate, next, recordDecision, undoPass: lastPass ? undoPass : undefined };
}
