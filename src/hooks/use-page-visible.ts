import { useEffect, useState } from 'react';
import { isPageForeground } from '../lib/browser-location';

/** True while the page is the visible, foreground tab (`document.visibilityState`), live. */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => isPageForeground());
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const update = () => setVisible(isPageForeground());
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}
