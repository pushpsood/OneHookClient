import { useLayoutEffect, useRef } from 'react';

/**
 * Keep a reader at the end through a rotation, keyboard resize or composer height change.
 * On shrink the old bottom matters. On expansion the browser may have already
 * clamped the scroll position to the new bottom.
 */
export function useChatLog(messages: readonly unknown[], loading: boolean, hasNotice: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const log = ref.current;
    if (!log) return;
    log.scrollTop = log.scrollHeight;
    if (typeof ResizeObserver === 'undefined') return;
    const bottom = () => log.scrollHeight - log.clientHeight;
    let lastBottom = bottom();
    const observer = new ResizeObserver(() => {
      if (log.scrollTop >= Math.min(lastBottom, bottom()) - 2) log.scrollTop = bottom();
      lastBottom = bottom();
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, [messages, loading, hasNotice]);
  return ref;
}
