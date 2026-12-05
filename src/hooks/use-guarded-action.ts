import { useCallback, useRef, useState } from 'react';

/**
 * Runs one async action per key at a time. The in-flight set lives in a ref, so a second click in the
 * same tick (before React re-renders the control as disabled) is ignored rather than starting a second
 * request. `isBusy(key)` drives the spinner and `disabled`.
 */
export function useGuardedAction() {
  const inFlight = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());

  const run = useCallback(async <T,>(key: string, action: () => Promise<T>): Promise<T | undefined> => {
    if (inFlight.current.has(key)) return undefined;
    inFlight.current.add(key);
    setBusy(new Set(inFlight.current));
    try {
      return await action();
    } finally {
      inFlight.current.delete(key);
      setBusy(new Set(inFlight.current));
    }
  }, []);

  const isBusy = useCallback((key: string) => busy.has(key), [busy]);
  const anyBusy = useCallback((prefix: string) => [...busy].some((key) => key.startsWith(prefix)), [busy]);

  return { run, isBusy, anyBusy };
}
