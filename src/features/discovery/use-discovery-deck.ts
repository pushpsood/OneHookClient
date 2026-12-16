import { useMemo, useState } from 'react';
import type { DiscoveryCandidate } from '../../types';

/**
 * Keep decisions above the tab views so returning from Messages or Likes cannot resurrect a card.
 * The server still owns ranking. Undo only restores a pass still present in this deck.
 */
// Search only visible cards. Never send another member's text to Mr OneHook.
export function sharesInterest(interests: string[] | undefined, topics: string[], bio?: string) {
  const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
    .replace(/\bice ?creams?\b/g, 'ice cream');
  const aliases: Record<string, string> = { movies: 'cinema', theater: 'theatre', soccer: 'football' };
  const label = (s: string) => aliases[words(s)] ?? words(s);
  const wanted = topics.map(label).filter(Boolean);
  if (!wanted.length || interests?.some(item => wanted.includes(label(item)))) return true;
  const text = ' ' + words(bio ?? '') + ' ';
  return wanted.some(term => ['love', 'like', 'enjoy', 'fan of', 'passionate about'].some(verb =>
    text.includes(' i ' + verb + ' ' + term + ' ') || text.startsWith(' ' + verb + ' ' + term + ' ')));
}

export function useDiscoveryDeck(allCandidates: DiscoveryCandidate[], topics?: string[]) {
  const candidates = useMemo(() => topics?.length
    ? allCandidates.filter(c => sharesInterest(c.interests, topics, c.bio)) : allCandidates, [allCandidates, topics]);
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

  return { candidate, recordDecision, undoPass: lastPass ? undoPass : undefined };
}
