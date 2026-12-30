import { useEffect, useRef } from 'react';

/**
 * Keep a reader at the end through a rotation, keyboard resize or composer height change.
 * Compare with the previous bottom since the browser has already reflowed the new viewport.
 */
export function useChatLog(messages: readonly unknown[], loading: boolean, hasNotice: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const log = ref.current;
    if (!log) return;
    log.scrollTop = log.scrollHeight;
    if (typeof ResizeObserver === 'undefined') return;
    const bottom = () => log.scrollHeight - log.clientHeight;
    let lastBottom = bottom();
    const observer = new ResizeObserver(() => {
      if (log.scrollTop >= lastBottom - 2) log.scrollTop = bottom();
      lastBottom = bottom();
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, [messages, loading, hasNotice]);
  return ref;
}
