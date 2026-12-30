import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  ReactNode,
  useEffect,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import { X, CheckCircle, AlertCircle, Info } from 'lucide-react';
import { UiElement, trackProps, hostScreen } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

type ToastType = 'success' | 'error' | 'info';

interface Toast {
  id: string;
  message: string;
  type: ToastType;
}

interface ToastContextType {
  showToast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

// A full-screen dialog can host the same notifications, including in-flight saves.
const ToastOutletContext = createContext<React.RefCallback<HTMLDivElement> | null>(null);

export function ToastOutlet() {
  const outlet = useContext(ToastOutletContext);
  return <div ref={outlet} />;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [outlet, setOutlet] = useState<HTMLDivElement | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef<Record<string, number>>({});

  const showToast = useCallback((message: string, type: ToastType = 'info') => {
    const id = Date.now().toString();
    setToasts((prev) => [...prev, { id, message, type }]);

    timers.current[id] = globalThis.setTimeout(() => {
      setToasts((prev) => prev.filter((toast) => toast.id !== id));
      delete timers.current[id];
    }, 5000) as unknown as number;
  }, []);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
    const timer = timers.current[id];
    if (timer) {
      globalThis.clearTimeout(timer);
      delete timers.current[id];
    }
  }, []);

  useEffect(() => {
    return () => {
      Object.keys(timers.current).forEach((id) => {
        globalThis.clearTimeout(timers.current[id]);
      });
      timers.current = {};
    };
  }, []);

  const stack = (
      <div data-toast-stack="" className="fixed bottom-20 left-4 right-4 sm:left-auto sm:bottom-8 sm:right-8 space-y-3 pointer-events-none" style={{ zIndex: 100 }}>
        <AnimatePresence>
          {toasts.map((toast) => (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 20, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="pointer-events-auto bg-white border border-border shadow-xl p-4 sm:p-6 w-full sm:w-auto sm:min-w-[300px] max-w-md flex items-start gap-3 sm:gap-4"
              role="status"
              aria-live="polite"
            >
              {toast.type === 'success' && (
                <CheckCircle className={`${ICON_SECTION.header.icon} text-green-600 shrink-0`} />
              )}
              {toast.type === 'error' && <AlertCircle className={`${ICON_SECTION.header.icon} text-red-600 shrink-0`} />}
              {toast.type === 'info' && <Info className={`${ICON_SECTION.header.icon} text-accent shrink-0`} />}

              <p className="text-sm flex-1 min-w-0 break-words">{toast.message}</p>

              <button
                onClick={() => removeToast(toast.id)}
                aria-label="Dismiss notification"
                {...trackProps(UiElement.SHARED_ALERT_DISMISS, { context: hostScreen() })}
                className="text-border hover:text-accent transition-colors shrink-0"
              >
                <X className={ICON_SECTION.modalHeader.icon} />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
  );

  return (
    <ToastContext.Provider value={{ showToast }}>
      <ToastOutletContext.Provider value={setOutlet}>{children}</ToastOutletContext.Provider>
      {outlet ? createPortal(stack, outlet) : stack}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return context;
}

const NOOP_TOAST: ToastContextType = { showToast: () => {} };

export function useOptionalToast() {
  return useContext(ToastContext) ?? NOOP_TOAST;
}
