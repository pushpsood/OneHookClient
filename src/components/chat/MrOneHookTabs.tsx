import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import {
  trackProps,
  UiElement,
  type UiElementId,
  type UiTrackOptions,
} from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

export interface MrOneHookTab {
  /** The saved chat's id; undefined for the new, unsaved chat. */
  sessionId?: string;
  title: string;
}

/**
 * Saved chats share a row with the new-chat button. Shorten labels within the available strip.
 *
 * The tabs give each label equal room and reserve extra space for the active delete button. Only the
 * active saved chat shows its delete control, so the row stays quiet. A round + ends the row. Every plan
 * saves chats (Free 1, Pro 3); at the cap, + replaces the least recent one. Motion is skipped with
 * reduced motion.
 */
export function MrOneHookTabs({
  tabs,
  activeId,
  leavingId,
  onSelect,
  onDelete,
  onAdd,
}: {
  tabs: MrOneHookTab[];
  activeId?: string;
  /** The tab being replaced: it shrinks away before the new chat takes its place. */
  leavingId?: string;
  onSelect: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
  onAdd: () => void;
}) {
  const newTabKey = tabs.find((t) => !t.sessionId) ? 'new' : undefined;
  // The new tab grows in softly once it appears.
  const [newShown, setNewShown] = useState(false);
  useEffect(() => {
    if (!newTabKey) {
      setNewShown(false);
      return;
    }
    const id = requestAnimationFrame(() => setNewShown(true));
    return () => cancelAnimationFrame(id);
  }, [newTabKey]);

  // Scroll only the tab strip. Switching chats must not move the conversation or page.
  const strip = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = strip.current;
    const tab = selected.current;
    if (!row || !tab) return;
    const reveal = () => {
      const left = tab.offsetLeft - 4;
      const right = tab.offsetLeft + tab.offsetWidth + 4;
      if (left < row.scrollLeft) row.scrollLeft = left;
      else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [activeId, tabs.length, newTabKey]);

  const track =
    'rounded-full bg-surface/90 backdrop-blur-sm border border-border shadow-[0_2px_8px_rgba(0,0,0,0.08)]';

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2" data-testid="mr-onehook-tabs">
      <div
        ref={strip}
        role="tablist"
        aria-label="Mr. OneHook chats"
        className={`relative flex-1 flex items-center p-1 h-11 min-w-0 overflow-x-auto no-scrollbar ${track}`}
      >
        {tabs.map((tab) => {
          const active = tab.sessionId === activeId || (!tab.sessionId && !activeId);
          const leaving = tab.sessionId !== undefined && tab.sessionId === leavingId;
          const isNew = !tab.sessionId;
          return (
            <div
              key={tab.sessionId ?? 'new'}
              ref={active ? selected : undefined}
              className={`h-full flex items-center justify-center rounded-full
                ${active && !isNew ? 'flex-[1_0_2rem] min-w-16' : isNew ? 'flex-1 min-w-12' : 'flex-1 min-w-8'}
                transition-[opacity,transform,background-color] duration-300 ease-out motion-reduce:transition-none
                ${active ? 'bg-white dark:bg-[#343436] shadow-[0_2px_6px_rgba(0,0,0,0.10)]' : ''}
                ${leaving ? 'scale-90 opacity-0' : ''}
                ${isNew && !newShown ? 'scale-90 opacity-0' : ''}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  if (tab.sessionId && !active) onSelect(tab.sessionId);
                }}
                {...trackProps(UiElement.CHAT_MR_ONEHOOK_SESSION_RESUME)}
                className={`@container/tab min-w-0 flex-1 h-full flex items-center justify-center text-sm cursor-pointer rounded-full
                  ${active ? 'font-semibold text-text' : 'text-text-secondary hover:text-text'}`}
                title={tab.title}
                aria-label={tab.title}
              >
                <span className="truncate">
                  {isNew ? (
                    <>
                      New<span className="hidden @min-[5rem]/tab:inline"> chat</span>
                    </>
                  ) : (
                    <>
                      <span className="hidden @min-[3.25rem]/tab:inline">Chat </span>
                      {tab.title.replace(/^Chat /, '')}
                    </>
                  )}
                </span>
              </button>
              {active && tab.sessionId && (
                <button
                  type="button"
                  onClick={() => onDelete(tab.sessionId!)}
                  {...trackProps(UiElement.CHAT_MR_ONEHOOK_SESSION_DELETE, { action: 'tap' })}
                  aria-label={`Delete ${tab.title}`}
                  className="shrink-0 size-8 rounded-full flex items-center justify-center text-text-secondary hover:text-text hover:bg-black/5 cursor-pointer"
                >
                  <X className={ICON_SECTION.section.badgeIcon} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onAdd}
        {...trackProps(UiElement.CHAT_MR_ONEHOOK_SESSION_NEW)}
        aria-label="New chat with Mr. OneHook"
        className={`shrink-0 w-11 h-11 flex items-center justify-center text-text cursor-pointer hover:bg-surface ${track}`}
      >
        <Plus className={ICON_SECTION.header.icon} />
      </button>
    </div>
  );
}

/** A calm confirmation (replace the least recent chat, or delete one), with an optional third action. */
export function MrOneHookConfirm({
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
  element,
  confirmOptions,
  cancelOptions,
  extra,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  /**
   * "Get Mr OneHook Pro" next to Replace for a Free member at the saved-chat cap (tracked as
   * `chat.mr_onehook_get_pro` = `session_cap`).
   */
  extra?: { label: string; onClick: () => void };
  /** Telemetry element for both buttons; the options tell Confirm and Cancel apart. */
  element: UiElementId;
  confirmOptions?: UiTrackOptions;
  cancelOptions?: UiTrackOptions;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
      role="presentation"
      data-track-exempt="backdrop: closing is tracked by the Cancel button"
      onClick={onCancel}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="mr-onehook-confirm-title"
        className="w-full min-w-0 max-w-sm max-h-full overflow-y-auto overscroll-contain [overflow-wrap:anywhere] rounded-2xl bg-surface border border-border p-4 sm:p-5 space-y-3 text-text shadow-xl"
        onClick={(e) => e.stopPropagation()}
        data-track-exempt="backdrop: only stops clicks inside the dialog from closing it"
      >
        <h2 id="mr-onehook-confirm-title" className="text-sm font-black">
          {title}
        </h2>
        <p className="text-xs text-text-secondary leading-relaxed">{body}</p>
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {extra && (
            <button
              type="button"
              onClick={extra.onClick}
              {...trackProps(UiElement.CHAT_MR_ONEHOOK_GET_PRO, { value: 'session_cap' })}
              className="min-h-10 px-3 py-1.5 rounded-xl border border-accent/50 text-accent text-xs font-semibold cursor-pointer mr-auto max-[400px]:w-full"
            >
              {extra.label}
            </button>
          )}
          <div className="flex max-w-full flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              {...trackProps(element, cancelOptions)}
              className="min-h-10 px-3 py-1.5 rounded-xl border border-border text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              {...trackProps(element, confirmOptions)}
              className="min-h-10 px-3 py-1.5 rounded-xl bg-ig-blue text-white text-xs font-semibold cursor-pointer"
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
