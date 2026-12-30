import { submitRecommendationEvents } from '../api/external-sdk-clients';

const prefix = 'onehook.mrOneHook.receipt.';
const lifetime = 600_000;
const valid = /^[a-f0-9-]{36}\.(open|dwell|skip)$/;

// Separate keys let tabs acknowledge their batches without overwriting other receipts.
export class RecommendationOutbox {
  private volatile = new Map<string, number>();
  private running = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private delays = new Map<string, number>();

  constructor(private readonly submit: typeof submitRecommendationEvents) {}

  record(owner: string, event: string) {
    if (!owner || !valid.test(event)) return;
    const key = prefix + owner + ':' + event;
    try {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, String(Date.now()));
    } catch {
      if (!this.volatile.has(key)) this.volatile.set(key, Date.now());
    }
    this.resume(owner);
  }

  private remove(key: string) {
    this.volatile.delete(key);
    try { localStorage.removeItem(key); } catch { /* Storage disabled. */ }
  }

  private pending(owner: string) {
    const entries = new Map(this.volatile);
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(prefix)) entries.set(key, Number(localStorage.getItem(key)));
      }
    } catch { /* Retry in memory in privacy mode. */ }
    const now = Date.now();
    const mine = prefix + owner + ':';
    return [...entries].filter(([key, at]) => {
      if (!Number.isFinite(at) || at > now || now - at >= lifetime) {
        this.remove(key);
        return false;
      }
      return key.startsWith(mine) && valid.test(key.slice(mine.length));
    }).sort((a, b) => a[1] - b[1]).slice(0, 15).map(([key]) => key.slice(mine.length));
  }

  resume(owner: string) {
    if (!owner || this.running.has(owner)) return;
    clearTimeout(this.timers.get(owner));
    this.timers.delete(owner);
    void this.drain(owner);
  }

  private async drain(owner: string) {
    this.running.add(owner);
    try {
      for (;;) {
        const events = this.pending(owner);
        if (!events.length) break;
        let acknowledged = false;
        try { acknowledged = await this.submit(owner, events); } catch { /* Keep until retry. */ }
        if (!acknowledged) {
          const wait = this.delays.get(owner) ?? 1000;
          this.delays.set(owner, Math.min(30000, wait * 2));
          this.timers.set(owner, setTimeout(() => this.resume(owner), wait));
          return;
        }
        for (const event of events) this.remove(prefix + owner + ':' + event);
        this.delays.delete(owner);
      }
      this.delays.delete(owner);
    } finally {
      this.running.delete(owner);
    }
  }
}

export const recommendationOutbox = new RecommendationOutbox(
  (owner, events) => submitRecommendationEvents(owner, events),
);

export function resumeRecommendations(owner?: string) {
  if (!owner) return;
  const wake = () => recommendationOutbox.resume(owner);
  wake();
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);
  document.addEventListener('visibilitychange', wake);
  return () => {
    window.removeEventListener('online', wake);
    window.removeEventListener('pageshow', wake);
    document.removeEventListener('visibilitychange', wake);
  };
}
