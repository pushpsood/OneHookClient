import { useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Eye } from 'lucide-react';
import { DiscoveryCard, type DiscoveryProfileData } from '../../features/discovery/DiscoveryCard';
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
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Lock body scroll when modal is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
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
            className="relative w-full max-w-[460px] max-h-[92dvh] z-10 flex flex-col bg-surface-card text-text border border-border shadow-2xl overflow-hidden"
          >
            {/* Sleek integrated header */}
            <div className="bg-accent text-bg px-4 sm:px-5 py-3 flex items-center justify-between gap-2 shrink-0 select-none">
              <div className="flex items-center gap-2 min-w-0">
                <Eye className={`${ICON_SECTION.modalHeader.icon} text-green-400 shrink-0`} />
                <span className="text-[10px] uppercase font-black tracking-[0.2em] sm:tracking-[0.25em] truncate">
                  Discovery Feed Preview
                </span>
                <span className="text-[8px] font-mono px-1.5 py-0.5 bg-bg/20 rounded text-bg tracking-normal shrink-0">
                  Live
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
            <div className="flex-1 overflow-y-auto overscroll-contain">
              <DiscoveryCard
                candidate={profileData}
                isPreview={true}
                className="border-none shadow-none max-w-full"
              />
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
