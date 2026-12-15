import { useState } from 'react';
import { createPortal } from 'react-dom';
import { CommentComposer } from '../../features/discovery/CommentComposer';
import type { LikeTarget } from '../../features/discovery/like-target';
import { DiscoveryCard, discoveryCardColumn, type DiscoveryProfileData } from '../../features/discovery/DiscoveryCard';
import { discoveryDistanceLabel } from '../../features/discovery/discovery-distance';

// One illustrative viewer, with no personalised recommendations or previous passes.
// The balance and distance are never read from the profile owner.
const distanceKm = 3;
const rosesRemaining = 1;

export function DiscoveryPreviewCard({ profile, expanded = false }: { profile: DiscoveryProfileData; expanded?: boolean }) {
  const [target, setTarget] = useState<LikeTarget | null>(null);
  const [confirmation, setConfirmation] = useState('');
  return (
    <div className={discoveryCardColumn}>
      <p className="px-4 py-2 text-xs text-text-secondary">
        Distance and roses are examples. {expanded && 'Try a heart to preview a like. Nothing is sent.'}
      </p>
      <DiscoveryCard
        isPreview
        onPreviewComment={expanded ? item => { setConfirmation(''); setTarget(item); } : undefined}
        allowPhotoZoom={expanded}
        candidate={{ ...profile, distanceKm, location: discoveryDistanceLabel(distanceKm) }}
        rosesRemaining={rosesRemaining}
      />
      {target && createPortal(
        <CommentComposer kind="preview" target={target} targetName={profile.displayName || profile.name || 'your profile'}
          onCancel={() => setTarget(null)}
          onSubmit={async () => {
            setConfirmation('Like previewed. Nothing was sent.');
            setTarget(null);
          }}
        />, document.body)}
      {confirmation && <p role="status" className="sticky bottom-3 mx-auto w-fit rounded-full bg-surface-card px-4 py-2 shadow">{confirmation}</p>}
    </div>
  );
}
