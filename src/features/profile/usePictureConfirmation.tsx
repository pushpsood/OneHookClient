import { useEffect, useRef, useState } from 'react';
import { ModalDialog } from '../../components/common/ModalDialog';
import { trackProps, UiElement } from '../../lib/analytics/analytics';
import { ProfilePhoto } from '../../components/common/ProfileMedia';
import type { ConfirmPicture, PicturePrompt } from './profile-photos';

export function usePictureConfirmation(ownerId: string, selected?: string | null, crop?: string, needsExtra = false) {
  const [reason, setReason] = useState<PicturePrompt | null>(null);
  const extra = useRef<File | null>(null);
  const resolve = useRef<(ok: boolean) => void>(undefined);
  useEffect(() => {
    setReason(null);
    return () => { resolve.current?.(false); resolve.current = undefined; };
  }, [ownerId]);

  const confirm: ConfirmPicture = next => new Promise(done => {
    if (next === 'replace') extra.current = null;
    resolve.current = done;
    setReason(next);
  });
  const finish = (ok: boolean) => {
    resolve.current?.(ok);
    resolve.current = undefined;
    setReason(null);
  };
  const mismatch = reason === 'mismatch';
  const swap = reason === 'swap';
  const first = reason === 'first';
  const title = first ? 'Use this as your main photo?' : mismatch ? 'Face did not match' : swap ? 'Swap main photo?' : 'Replace rejected photo?';
  const dialog = reason && (
    <ModalDialog open label={title} onClose={() => finish(false)} className="max-w-sm p-5 rounded-2xl bg-surface-card text-text">
      <h3 className="text-lg font-bold">{title}</h3>
      {selected && (
        <div className="mx-auto mt-3 w-32 aspect-[3/4] overflow-hidden rounded-xl">
          <ProfilePhoto src={selected} alt="New main photo" transform={crop} />
        </div>
      )}
      <p className="mt-2 text-sm text-text-secondary">
        {first
          ? 'Saving this order will also make this your main photo in chat. The photo will be checked again.'
          : mismatch
          ? 'This photo doesn’t match your face scan. Keeping it removes your verified badge. You can cancel and choose a different photo.'
          : swap
          ? 'Your current main photo will move into this photo’s place. Both photos will be checked again.'
          : 'Your rejected photo will be removed. The new main photo will be checked again.'}
      </p>
      <form onSubmit={event => { event.preventDefault(); finish(true); }}
        {...trackProps(UiElement.PROFILE_EDIT_PHOTO_SET_PRIMARY)}>
        {needsExtra && reason === 'replace' && (
          <label className="block mt-3 text-sm text-text">
            Add a photo to fill the open spot and keep at least three.
            <input type="file" required accept="image/*" className="mt-2 block w-full"
              {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
              onChange={event => { extra.current = event.target.files?.[0] ?? null; }} />
          </label>
        )}
      <div className="flex justify-end gap-3 mt-5">
        <button type="button" onClick={() => finish(false)} className="min-h-11 px-3"
          {...trackProps(UiElement.PROFILE_EDIT_PHOTO_SET_PRIMARY, { action: 'dismiss' })}>Cancel</button>
        <button type="submit" className="min-h-11 px-4 bg-accent text-bg rounded-xl font-bold"
          {...trackProps(UiElement.PROFILE_EDIT_PHOTO_SET_PRIMARY)}>{mismatch ? 'Keep unverified' : swap ? 'Swap photos' : 'Use photo'}</button>
      </div>
      </form>
    </ModalDialog>
  );
  return { confirm, dialog, extraPhoto: () => extra.current };
}
