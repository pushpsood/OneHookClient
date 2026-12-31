/**
 * Compare Likes side-by-side table & Must teaser (mirrors iOS `LikesCompareViewController.swift`).
 */
import { useEffect, useRef, useState } from 'react';
import { isPaidSubscriptionTier } from 'onehook-api-client/membership';
import { promptTitle } from '../../lib/written-prompts';
import { ArrowLeft, ArrowRight, CheckCircle2, GripVertical, Sparkles, X } from 'lucide-react';
import { RoseIcon } from '../../components/ui/RoseIcon';
import { ModalDialog } from '../../components/common/ModalDialog';
import { MediaImage } from '../../components/common/MediaImage';
import type { ReceivedLike } from '../../api/rest';
import type { SubscriptionTier, MatchingProfile } from '../../types';
import { FALLBACK_PROFILE_IMAGE } from '../../utils/profile-image';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

export interface CompareLikeEntry {
  like: ReceivedLike;
  profile?: MatchingProfile | null;
}

export function LikesCompareDialog({
  open,
  onClose,
  entries,
  tier,
  onRemove,
  onReorder,
  onInspect,
  onUpgrade,
}: {
  open: boolean;
  onClose: () => void;
  entries: readonly CompareLikeEntry[];
  tier?: SubscriptionTier;
  onRemove: (userId: string) => void;
  onReorder?: (ids: string[]) => void;
  onInspect: (userId: string) => void;
  onUpgrade: () => void;
}) {
  const locked = !isPaidSubscriptionTier(tier);
  const shown = entries.slice(0, 5);

  return (
    <ModalDialog open={open} onClose={onClose} labelledBy="compare-likes-title" className={locked ? "max-w-lg" : "max-w-6xl max-sm:w-[calc(100%-1rem)]! max-sm:max-h-[96dvh]!"}>
      <div className="px-4 py-2 border-b border-border flex items-center justify-between gap-2 shrink-0">
        <h2 id="compare-likes-title" className="text-base font-bold text-text min-w-0 truncate">
          Compare likes ({shown.length})
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close compare likes"
          {...trackProps(UiElement.SHARED_ALERT_DISMISS, { action: 'dismiss' })}
          className={`${ICON_SECTION.modalHeader.button} min-w-11 min-h-11`}
        >
          <X className={ICON_SECTION.modalHeader.icon} />
        </button>
      </div>

      {locked ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-accent/10 text-accent mx-auto flex items-center justify-center">
            <Sparkles className="w-6 h-6" aria-hidden="true" />
          </div>
          <h3 className="text-lg font-serif italic font-bold text-text">
            Compare admirers side by side
          </h3>
          <p className="text-sm text-text-secondary max-w-md mx-auto leading-relaxed">
            Pick up to 5 people who liked your profile and compare their bio, prompts, distance, and comments together on Super and Infinity.
          </p>
          <button
            type="button"
            onClick={() => {
              onClose();
              onUpgrade();
            }}
            // TODO(telemetry-parity): switch to UiElement.LIKES_YOU_COMPARE_UPGRADE once enabled on web.
            data-track-exempt="disabled: pending telemetry web parity enablement for likes_you.compare_upgrade"
            className="px-6 py-2.5 rounded-xl bg-accent text-bg text-xs font-semibold hover:opacity-90 cursor-pointer"
          >
            Compare Super &amp; Infinity
          </button>
        </div>
      ) : shown.length === 0 ? (
        <div className="p-8 text-center text-xs text-text-secondary">
          Select at least 2 likes to compare them side by side.
        </div>
      ) : (
        <CompareColumns entries={shown} onReorder={onReorder} onRemove={onRemove}
          onInspect={(id) => { onClose(); onInspect(id); }} />
      )}
    </ModalDialog>
  );
}

function comparisonRows(entries: readonly CompareLikeEntry[]) {
  const humanize = (text?: string) => text?.replaceAll('_', ' ').toLowerCase().replace(/^./, c => c.toUpperCase());
  const rows: [string, (entry: CompareLikeEntry) => string | undefined][] = [
    ['Liked', ({ like }) => humanize(like.likeTargetType) ?? 'Profile'],
    ['Their note', ({ like }) => like.comment?.trim()],
    ['Bio', ({ profile }) => profile?.bio],
    ['Distance', ({ like }) => like.distanceKm != null ? `${like.distanceKm} km` : undefined],
    ['Looking for', ({ profile }) => humanize(profile?.relationshipType)],
    ['Lives in', ({ profile }) => profile?.currentLocation],
    ['Work', ({ profile }) => profile?.work],
    ['Education', ({ profile }) => profile?.education],
    ['Interests', ({ profile }) => profile?.interests?.map(humanize).join(', ')],
    ['Languages', ({ profile }) => profile?.languages?.map(humanize).join(', ')],
    ['Prompts', ({ profile }) => profile?.prompts?.map(p => promptTitle(p.promptId) + '\n' + p.answer).join('\n\n')],
  ];
  return rows.filter(([, value]) => entries.some(value));
}

// Only positions move. Don't put profile identifiers or photos in a browser drag payload.
function CompareColumns({ entries, onReorder, onRemove, onInspect }: {
  entries: readonly CompareLikeEntry[];
  onReorder?: (ids: string[]) => void;
  onRemove: (id: string) => void;
  onInspect: (id: string) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const x = useRef(0);
  const rows = comparisonRows(entries);
  const movable = Boolean(onReorder && entries.length > 1);
  const columns = () => Array.from<HTMLElement>(viewport.current?.querySelectorAll('[data-column]') ?? []);
  function destination(clientX: number) {
    const items = columns();
    const target = items.findIndex(item => clientX < item.getBoundingClientRect().right);
    return target < 0 ? items.length - 1 : target;
  }
  function move(from: number, to: number) {
    if (!onReorder || from === to || !entries[from] || !entries[to]) return;
    const ids = entries.map(e => e.like.fromUserId);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    onReorder(ids);
    setAnnouncement(`${entries[from].profile?.displayName ?? 'Profile'} moved to position ${to + 1} of ${entries.length}.`);
    requestAnimationFrame(() => {
      columns()[to]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  }

  // Scroll at the edges while the finger is held still, so even the fifth column is reachable.
  useEffect(() => {
    const pane = viewport.current;
    if (!pane || !drag) return;
    let frame: number;
    const follow = () => {
      const { left, right } = pane.getBoundingClientRect();
      if (x.current < left + 30) pane.scrollLeft -= 8;
      else if (x.current > right - 30) pane.scrollLeft += 8;
      const to = destination(x.current);
      setDrag(d => d && d.to !== to ? { ...d, to } : d);
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [drag?.from]);

  return (
    <>
      {movable && <p className="shrink-0 px-4 pt-2 text-xs text-text-secondary">Drag the grip or use the arrows to move profiles.</p>}
      <span aria-live="polite" className="sr-only">{announcement}</span>
      <div ref={viewport} className="min-h-0 overflow-auto overscroll-contain p-2 sm:p-4">
        <div className="grid gap-x-2 sm:gap-x-3"
          style={{ gridTemplateColumns: `repeat(${entries.length}, minmax(clamp(132px, 40vw, 210px), 1fr))` }}>
          {entries.map((entry, index) => {
            const { like, profile } = entry;
            const name = profile?.displayName || like.fromUserId;
            const isRose = like.likeKind === 'ROSE';
            return (
              <section key={like.fromUserId} data-column={index}
                style={{ gridRow: `span ${rows.length + 4}` }}
                className={`grid min-w-0 grid-rows-subgrid rounded-2xl border bg-surface px-2 pb-2 sm:px-3 ${isRose ? 'border-rose-400/60' : 'border-border'} ${drag?.from === index ? 'opacity-60' : drag?.to === index ? 'ring-2 ring-accent bg-surface-hover' : ''}`}>
                <div className="flex min-h-11 items-center justify-between">
                  {movable && <>
                    <button type="button" aria-label={`Move ${name} left`} disabled={index === 0}
                      data-track-exempt="disabled: no web event for comparison reordering"
                      onClick={() => move(index, index - 1)}
                      className="flex min-h-11 flex-1 justify-center items-center rounded-lg hover:bg-surface-hover disabled:opacity-25 enabled:cursor-pointer">
                      <ArrowLeft className="size-4" aria-hidden />
                    </button>
                    <span title="Drag to move" aria-hidden="true" data-grip=""
                      data-track-exempt="disabled: no web event for comparison reordering"
                      className="flex h-11 flex-1 touch-none select-none items-center justify-center cursor-grab active:cursor-grabbing"
                      onPointerDown={e => {
                        if (!e.isPrimary || e.button !== 0) return;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        x.current = e.clientX;
                        setDrag({ from: index, to: index });
                      }}
                      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) x.current = e.clientX; }}
                      onPointerUp={e => {
                        if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                        const bounds = viewport.current?.getBoundingClientRect();
                        if (bounds && e.clientY >= bounds.top && e.clientY <= bounds.bottom) {
                          move(drag.from, destination(e.clientX));
                        }
                        setDrag(null);
                      }}
                      onPointerCancel={() => setDrag(null)}
                      onLostPointerCapture={() => setDrag(null)}>
                      <GripVertical className="size-5" />
                    </span>
                    <button type="button" aria-label={`Move ${name} right`} disabled={index === entries.length - 1}
                      data-track-exempt="disabled: no web event for comparison reordering"
                      onClick={() => move(index, index + 1)}
                      className="flex min-h-11 flex-1 justify-center items-center rounded-lg hover:bg-surface-hover disabled:opacity-25 enabled:cursor-pointer">
                      <ArrowRight className="size-4" aria-hidden />
                    </button>
                  </>}
                </div>
                <div className="relative aspect-[4/5] w-full max-w-[260px] justify-self-center overflow-hidden rounded-xl bg-bg">
                  <MediaImage variant="THUMBNAIL" src={profile?.pictures?.[0] || FALLBACK_PROFILE_IMAGE}
                    alt={name} className="h-full w-full object-cover" />
                  <button type="button" onClick={() => onRemove(like.fromUserId)}
                    aria-label={`Remove ${name} from comparison`}
                    data-track-exempt="disabled: pending telemetry web parity enablement for likes_you.compare_remove"
                    className="absolute top-1 right-1 size-9 rounded-full bg-black/65 text-white flex items-center justify-center hover:bg-black cursor-pointer">
                    <X className={ICON_SECTION.section.actionIcon} />
                  </button>
                  {isRose && <span className="absolute bottom-1 left-1 inline-flex items-center gap-1 px-2 py-1 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                    <RoseIcon className={ICON_SECTION.section.badgeIcon} /> Rose
                  </span>}
                </div>
                <h3 className="sticky -top-2 z-10 flex items-center gap-1 bg-surface py-2 text-sm font-bold text-text sm:-top-4 [overflow-wrap:anywhere]">
                  {name}{profile?.age ? `, ${profile.age}` : ''}
                  {profile?.verified && <CheckCircle2 aria-label="Verified" className={`${ICON_SECTION.section.actionIcon} text-ig-blue`} />}
                </h3>
                {rows.map(([label, value]) => (
                  <div key={label} className="border-t border-border py-2 text-xs leading-relaxed sm:text-sm [overflow-wrap:anywhere]">
                    <div className="text-[11px] font-medium text-text-secondary">{label}</div>
                    <p className="whitespace-pre-line">{value(entry) || '—'}</p>
                  </div>
                ))}
                <button type="button" onClick={() => onInspect(like.fromUserId)}
                  {...trackProps(UiElement.LIKES_YOU_LIKE_BACK, { value: 'compare' })}
                  className="mt-2 min-h-11 rounded-xl bg-accent text-bg text-xs font-semibold hover:opacity-90 cursor-pointer">
                  View &amp; Like Back
                </button>
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}
