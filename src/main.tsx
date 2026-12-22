import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Root element #root not found');
}

function OfflineNotice() {
  const [offline, setOffline] = useState(navigator.onLine === false);
  useEffect(() => {
    const changed = () => setOffline(navigator.onLine === false);
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    return () => {
      window.removeEventListener('online', changed);
      window.removeEventListener('offline', changed);
    };
  }, []);
  return offline ? <div role="status" className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[9999] pointer-events-none rounded-full bg-text text-bg text-sm px-4 py-1">Offline</div> : null;
}

createRoot(root).render(
  <StrictMode>
    <App />
    <OfflineNotice />
  </StrictMode>
);

// Remove the initial splash once the app has mounted and painted a frame.
// Styles are applied by first paint (render-blocking CSS in prod; injected
// before render in dev), so revealing the app here is flash-free.
function dismissSplash() {
  const splash = document.getElementById('app-splash');
  if (!splash) return;
  splash.classList.add('app-splash--hidden');
  window.setTimeout(() => splash.remove(), 450);
}

requestAnimationFrame(() => requestAnimationFrame(dismissSplash));
