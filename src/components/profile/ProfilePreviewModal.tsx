import { useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Eye } from 'lucide-react';
import { DiscoveryPreviewCard } from './DiscoveryPreviewCard';
import type { DiscoveryProfileData } from '../../features/discovery/DiscoveryCard';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

interface ProfilePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  profileData: DiscoveryProfileData;
}

export function ProfilePreviewModal({
  isOpen,
  onClose,
  profileData,
}: ProfilePreviewModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      // Let the full-screen photo viewer dismiss first.
      const activeDialog = document.activeElement?.closest('[aria-modal="true"]');
      if (e.key === 'Escape' && (!activeDialog || activeDialog === dialogRef.current)) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center sm:p-6 overflow-y-auto">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/75 backdrop-blur-sm transition-opacity"
            aria-hidden="true"
            data-track-exempt="backdrop: click-away that dismisses the profile preview; the explicit close control is tracked."
          />

          {/* Modal Container */}
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 16 }}
            transition={{ type: 'spring', duration: 0.35, bounce: 0.05 }}
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Draft preview"
            tabIndex={-1}
            className="relative outline-none w-full max-w-[500px] sm:max-w-[532px] max-h-[100dvh] sm:max-h-[92dvh] z-10 flex flex-col bg-surface-card text-text ring-1 ring-border shadow-2xl overflow-hidden"
          >
            {/* Sleek integrated header */}
            <div className="bg-accent text-bg px-4 sm:px-5 py-3 flex items-center justify-between gap-2 shrink-0 select-none">
              <div className="flex items-center gap-2 min-w-0">
                <Eye className={`${ICON_SECTION.modalHeader.icon} text-green-400 shrink-0`} />
                <span className="text-[10px] uppercase font-black tracking-[0.2em] sm:tracking-[0.25em] truncate">
                  Draft preview
                </span>
              </div>
              <button
                type="button"
                onClick={onClose}
                {...trackProps(UiElement.PROFILE_PREVIEW_OPEN, { action: 'dismiss' })}
                className="w-8 h-8 flex items-center justify-center text-bg/70 hover:text-bg hover:bg-bg/10 rounded-lg transition-colors cursor-pointer"
                title="Close (Esc)"
              >
                <X className={ICON_SECTION.modalHeader.icon} />
              </button>
            </div>

            {/* Scrollable Discovery Card */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
              <DiscoveryPreviewCard profile={profileData} expanded />
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
