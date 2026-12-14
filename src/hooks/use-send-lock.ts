import { useCallback, useEffect, useState } from 'react';
import { type SendLock, type SmsCodeRefusal, sendLockFor, sendLocked } from '../lib/sms-code-request';

/** setTimeout's ceiling (about 24.8 days); a longer lock is re-armed when this fires. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Keeps a send/resend button disabled until the `retryAt` a refused code request named
 * (lib/sms-code-request.ts), and re-enables it on its own once that time passes.
 */
export function useSendLock() {
  const [lock, setLock] = useState<SendLock | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!lock) return;
    const delay = lock.until - Date.now();
    if (delay <= 0) {
      setLock(null);
      return;
    }
    const timer = setTimeout(() => {
      if (lock.until <= Date.now()) setLock(null);
      else setTick((n) => n + 1);
    }, Math.min(delay, MAX_TIMEOUT_MS));
    return () => clearTimeout(timer);
  }, [lock, tick]);

  /** Locks after a refusal with a time still ahead; any other refusal leaves the button as it is. */
  const lockAfter = useCallback((refusal: SmsCodeRefusal | null, target: string) => {
    const next = sendLockFor(refusal, target);
    if (next) setLock(next);
  }, []);

  const clear = useCallback(() => setLock(null), []);

  /** The lock for `target`, or null when it can send. */
  const lockFor = useCallback(
    (target: string): SendLock | null => (lock && sendLocked(lock, target) ? lock : null),
    [lock]
  );

  return { lockAfter, lockFor, clear };
}
