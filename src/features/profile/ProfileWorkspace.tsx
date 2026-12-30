import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, Eye, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { HeaderSlot } from '../../app/HeaderSlot';
import { ModalDialog } from '../../components/common/ModalDialog';
import { ToastOutlet } from '../../components/common/Toast';
import { DiscoveryPreviewCard } from '../../components/profile/DiscoveryPreviewCard';
import type { DiscoveryProfileData } from '../discovery/DiscoveryCard';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import './profile.css';

// Measured inside the app shell, after navigation, scrollbars and page gutters.
const editorWidth = 560;
const previewWidth = 360;
const columnGap = 24;

export function ProfileWorkspace({ children, preview, footer, saving }: {
  children: ReactNode;
  preview?: DiscoveryProfileData;
  footer?: ReactNode;
  saving?: boolean;
}) {
  const workspace = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [fits, setFits] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [previewOwner, setPreviewOwner] = useState<string | null>(null);
  const savedScroll = useRef<{ owner: string; top: number } | null>(null);
  const available = Boolean(preview);

  // A resizing keyboard or a newly visible save bar can cover a field after
  // the browser's focus scroll. Only move the editor, never the whole page.
  useLayoutEffect(() => {
    const pane = editor.current;
    if (!pane || typeof ResizeObserver === 'undefined') return;
    let height = pane.clientHeight;
    const observer = new ResizeObserver(() => {
      const previous = height;
      height = pane.clientHeight;
      const field = document.activeElement;
      if (height >= previous || !field?.matches('input, textarea, select') || !pane.contains(field)) return;
      const bounds = pane.getBoundingClientRect();
      const rect = field.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
        pane.scrollTop += rect.top - bounds.top - Math.max(0, (height - rect.height) / 2);
      }
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const node = workspace.current;
    if (!node || !available || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      setFits(contentRect.width >= editorWidth + previewWidth + columnGap && contentRect.height >= 320);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [available]);

  const expanded = available && fits && !collapsed;
  const fullScreen = !fits && previewOwner !== null && previewOwner === preview?.id;
  useLayoutEffect(() => {
    if (fullScreen || savedScroll.current === null) return;
    // The shared footer just returned to the editor. Restore after its height is accounted for,
    // including when the editor was scrolled to the very last field before previewing.
    if (editor.current && savedScroll.current.owner === preview?.id) {
      if (fits) setCollapsed(false);
      editor.current.scrollTop = savedScroll.current.top;
      toggle.current?.focus({ preventScroll: true });
    }
    savedScroll.current = null;
    setPreviewOwner(null);
  }, [fits, fullScreen, preview?.id]);

  return (
    <div ref={workspace} className="profile-workspace flex h-full min-w-0 flex-col">
      <h1 className="sr-only">My profile</h1>
      {preview && (
        <HeaderSlot id="topbar-center-slot">
          <button ref={toggle} type="button" aria-expanded={fits ? expanded : undefined}
            aria-haspopup={fits ? undefined : 'dialog'} aria-controls={expanded ? 'profile-preview' : undefined}
            onClick={() => {
              if (fits) {
                setCollapsed(!collapsed);
              } else {
                savedScroll.current = { owner: preview.id, top: editor.current?.scrollTop ?? 0 };
                setPreviewOwner(preview.id);
              }
            }}
            {...trackProps(UiElement.PROFILE_PREVIEW_OPEN, expanded ? { action: 'dismiss' } : {})}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 self-end rounded-xl border border-border bg-surface-card px-3 text-sm font-semibold hover:bg-surface-hover @max-[7rem]/preview:px-2">
            {!fits ? <>
              <Eye className="size-4 @min-[4.75rem]/preview:@max-[7rem]/preview:hidden" aria-hidden />
              <span className="@max-[4.75rem]/preview:sr-only">Preview</span>
            </> : expanded ? <>Hide preview <PanelRightClose className="size-4" aria-hidden /></>
              : <>Show feed preview <PanelRightOpen className="size-4" aria-hidden /></>}
          </button>
        </HeaderSlot>
      )}
      <div className="profile-layout min-h-0 w-full flex-1" data-expanded={expanded} style={{ columnGap }}>
        <div className="profile-column min-w-0 min-h-0 flex flex-col">
          <div ref={editor} className="profile-editor flex-1 min-h-0 overflow-y-auto" role="region" inert={saving} aria-label="Profile editor">
            {children}
          </div>
          {!fullScreen && footer}
        </div>
        {expanded && preview && (
          <aside key={preview.id} id="profile-preview" className="profile-preview min-w-0 overflow-y-auto" aria-label="Feed preview">
            <DiscoveryPreviewCard profile={preview} />
          </aside>
        )}
      </div>
      {fullScreen && preview && (
        <ModalDialog open labelledBy="feed-preview-title" dismissOnBackdrop={false}
          onClose={() => setPreviewOwner(null)} className="profile-fullscreen">
          <div className="relative flex shrink-0 items-center justify-center border-b border-border px-20">
            <button type="button" aria-label="Back to profile" onClick={() => setPreviewOwner(null)}
              {...trackProps(UiElement.PROFILE_PREVIEW_OPEN, { action: 'dismiss' })}
              className="absolute left-1 flex min-h-11 items-center gap-0.5 rounded-xl pl-1 pr-2 text-sm font-medium hover:bg-surface-hover">
              <ChevronLeft className="size-5" aria-hidden /> Back
            </button>
            <h2 id="feed-preview-title" className="py-3 text-center font-semibold">Feed preview</h2>
          </div>
          <div className="profile-preview min-h-0 flex-1 overflow-y-auto pt-3" role="region" aria-label="Profile card">
            <DiscoveryPreviewCard profile={preview} />
          </div>
          {footer}
          <ToastOutlet />
        </ModalDialog>
      )}
    </div>
  );
}
