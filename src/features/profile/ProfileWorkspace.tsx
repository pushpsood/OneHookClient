import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Eye, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { DiscoveryPreviewCard } from '../../components/profile/DiscoveryPreviewCard';
import type { DiscoveryProfileData } from '../discovery/DiscoveryCard';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import './profile.css';

// Measured inside the app shell, after navigation, scrollbars and page gutters.
const editorWidth = 560;
const previewWidth = 360;
const columnGap = 24;

export function ProfileWorkspace({ children, preview, tierLabel, footer, saving }: {
  children: ReactNode;
  preview?: DiscoveryProfileData;
  tierLabel?: string;
  footer?: ReactNode;
  saving?: boolean;
}) {
  const workspace = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const available = Boolean(preview);
  useLayoutEffect(() => {
    const node = workspace.current;
    if (!node || !available || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      setFits(contentRect.width >= editorWidth + previewWidth + columnGap && contentRect.height >= 320);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [available]);

  const canPreview = available && fits;
  const expanded = canPreview && !collapsed;
  return (
    <div ref={workspace} className="profile-workspace h-full min-w-0">
      <div className="profile-layout" data-expanded={expanded} style={{ columnGap }}>
        <div className="profile-heading flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight">My profile</h1>
          {tierLabel && <span className="profile-tier rounded-full px-2.5 py-1 text-xs font-semibold">{tierLabel}</span>}
        </div>
        {canPreview && (
          <div className="profile-toggle flex items-center justify-between gap-3">
            {expanded && <h2 id="feed-preview-title" className="flex items-center gap-2 font-semibold">
              <Eye className="size-5" aria-hidden /> Feed preview
            </h2>}
            <button type="button" aria-expanded={expanded} aria-controls={expanded ? 'profile-preview' : undefined}
              onClick={() => setCollapsed(!collapsed)}
              {...trackProps(UiElement.PROFILE_PREVIEW_OPEN, expanded ? { action: 'dismiss' } : {})}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border bg-surface-card px-3 text-sm font-semibold hover:bg-surface-hover">
              {expanded ? <>Hide preview <PanelRightClose className="size-4" aria-hidden /></>
                : <>Show feed preview <PanelRightOpen className="size-4" aria-hidden /></>}
            </button>
          </div>
        )}
        <div className="profile-column min-w-0 min-h-0 flex flex-col">
          <div className="profile-editor flex-1 min-h-0 overflow-y-auto" role="region" inert={saving} aria-label="Profile editor">
            {children}
          </div>
          {footer}
        </div>
        {expanded && preview && (
          <aside key={preview.id} id="profile-preview" className="profile-preview min-w-0 overflow-y-auto" aria-labelledby="feed-preview-title">
            <DiscoveryPreviewCard profile={preview} />
          </aside>
        )}
      </div>
    </div>
  );
}
