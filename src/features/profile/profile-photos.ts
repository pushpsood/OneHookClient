import { ProfileApi } from '../../api/profile';
import { errorCode } from '../../lib/api-errors';
import { toUserProfile } from '../../lib/profile-model';
import type { UserProfile } from '../../types';

export function avatarVerdict(user: UserProfile) {
  const fields = user.fieldModerationStatus;
  return user.avatarKey ? fields?.[user.avatarKey] ?? fields?.avatarKey : undefined;
}

export function rejectedPicture(status?: string) {
  return ['REJECTED', 'AI_GENERATED_IMAGE'].includes(status?.toUpperCase() ?? '');
}

export function gallery(user: UserProfile) {
  const keys = user.pictures?.length ? user.pictures : user.photos ?? [];
  const avatar = user.avatarKey;
  return [...new Set([...(avatar ? [avatar] : []), ...keys].filter(Boolean))];
}

export const minimumPhotos = 3;

export function rejectedSlot(user: UserProfile) {
  return gallery(user).findIndex(photo =>
    rejectedPicture(photo === user.avatarKey ? avatarVerdict(user) : user.fieldModerationStatus?.[photo]));
}

export function canDeletePhoto(user: UserProfile, key: string) {
  const pictures = gallery(user);
  return key !== user.avatarKey && pictures.includes(key) && pictures.filter(p =>
    p !== key && !rejectedPicture(p === user.avatarKey ? avatarVerdict(user) : user.fieldModerationStatus?.[p])
  ).length >= minimumPhotos;
}

export function needsAnotherPhoto(user: UserProfile) {
  return rejectedPicture(avatarVerdict(user)) && gallery(user).filter(p =>
    p !== user.avatarKey && !rejectedPicture(user.fieldModerationStatus?.[p])
  ).length < minimumPhotos;
}

export function canUsePhoto(user: UserProfile, key: string) {
  return Boolean(key && key !== user.avatarKey && gallery(user).includes(key) &&
    !/\.(mp4|mov|webm|m4v|avi|mkv)([?#]|$)/i.test(key) &&
    user.fieldModerationStatus?.[key]?.toUpperCase() === 'APPROVED');
}

export const savedKey = (key: string) => key.replace(/^pending\//, 'media/');

export function pictureError(err: unknown) {
  switch (errorCode(err)) {
    case 'FACE_CHECK_LIMIT': return 'You’ve reached the face check limit. Try again later.';
    case 'FACE_CHECK_UNAVAILABLE': return 'The face check is unavailable. Please try again later.';
    case 'MATCHING_ERASING': return 'Matching is being turned off. Wait for it to finish.';
    case 'AVATAR_REQUIRED': return 'Choose a replacement photo while you have a matching profile.';
    default: return 'Could not change your profile picture. Please try again.';
  }
}

export type PicturePrompt = 'swap' | 'replace' | 'mismatch';
export type ConfirmPicture = (reason: PicturePrompt) => Promise<boolean>;

// A mismatch saves nothing. Reuse the same object for the explicit opt-in so the face
// check is not repeated. Declining, dismissing or any other error must never opt in.
export async function saveWithFaceCheck(
  write: (keepUnverified: boolean) => Promise<unknown>,
  confirm: ConfirmPicture,
) {
  try {
    await write(false);
  } catch (err) {
    if (errorCode(err) !== 'AVATAR_FACE_MISMATCH') throw err;
    if (!await confirm('mismatch')) return false;
    await write(true);
  }
  return true;
}

// Server-side CHAT writes also replace the first matching picture. Until a fresh read,
// clear the old avatar's verdict, crop and verification rather than inheriting them.
export function withAvatar(user: UserProfile, key: string): UserProfile {
  const avatarKey = savedKey(key);
  const fields = { ...user.fieldModerationStatus };
  const transforms = { ...user.pictureTransforms };
  if (user.avatarKey) {
    delete fields[user.avatarKey];
    delete transforms[user.avatarKey];
  }
  delete fields.avatarKey;
  const pictures = user.matchingStatus
    ? [avatarKey, ...gallery(user).filter(p => p !== user.avatarKey && p !== avatarKey)]
    : [];
  if (user.matchingStatus) fields[avatarKey] = 'PENDING';
  return {
    ...user, avatarKey, pictures, photos: pictures, verified: false, pictureTransforms: transforms,
    fieldModerationStatus: fields, moderationStatus: user.matchingStatus ? 'PENDING_MEDIA' : user.moderationStatus,
  };
}

// With no avatar the server copies the first matching object into chat and
// renames its crop. Reflect that write even if the follow-up refresh is slow.
export function withSavedGallery(user: UserProfile, keys: string[]): UserProfile {
  const pictures = keys.map(savedKey);
  const fields = { ...user.fieldModerationStatus };
  for (const key of keys) if (key.startsWith('pending/')) fields[savedKey(key)] = 'PENDING';
  const updated = { ...user, pictures, photos: pictures, fieldModerationStatus: fields };
  if (user.avatarKey || !pictures.length) return updated;
  const first = pictures[0];
  const avatar = first.replace(/^media\/([^/]+)\/matching\//, 'media/$1/chat/');
  const transforms = { ...user.pictureTransforms };
  if (transforms[first]) transforms[avatar] = transforms[first];
  if (avatar !== first) delete transforms[first];
  delete fields[first];
  return withAvatar({ ...updated, pictures: pictures.slice(1), photos: pictures.slice(1), pictureTransforms: transforms }, avatar);
}

export type GalleryEdit = { source: string; previous?: string; previousCrop?: string };
export type PictureResult = { user: UserProfile; unfinished?: GalleryEdit };

// The avatar is already saved. Retrying should never replay an outdated photo
// list, upload the image again or repeat a face check.
export async function finishPhotoChange(owner: UserProfile, edit: GalleryEdit, checkOwner: () => void) {
  checkOwner();
  const fresh = await ProfileApi.getMine();
  if (!owner.avatarKey || fresh.chat?.userId !== owner.id || fresh.matching?.userId !== owner.id ||
      fresh.chat?.avatarKey !== owner.avatarKey) throw new Error('Profile changed');
  const latest = toUserProfile(fresh);
  if (!gallery(latest).includes(edit.source)) return latest;
  checkOwner();
  return commitGallery(latest, edit);
}

function editedGallery(user: UserProfile, { source, previous, previousCrop }: GalleryEdit) {
  const avatar = user.avatarKey!;
  const pictures = gallery(user).flatMap(photo => photo === source ? (previous ? [previous] : []) : [photo]);
  const transforms = { ...user.pictureTransforms };
  if (transforms[source] && !transforms[avatar]) transforms[avatar] = transforms[source];
  if (previous && previousCrop) transforms[previous] = previousCrop;
  delete transforms[source];
  const fields = { ...user.fieldModerationStatus };
  delete fields[source];
  if (previous) fields[previous] = 'PENDING';
  return { ...user, pictures, photos: pictures, fieldModerationStatus: fields, pictureTransforms: transforms };
}

async function commitGallery(user: UserProfile, edit: GalleryEdit): Promise<UserProfile> {
  const draft = editedGallery(user, edit);
  const response = await ProfileApi.upsertMatching({
    pictures: draft.pictures.slice(1), pictureTransforms: draft.pictureTransforms,
  });
  const stored = edit.previous ? editedGallery(user, { ...edit, previous: savedKey(edit.previous) }) : draft;
  return { ...stored, matchingStatus: response.status, lastEditedAt: response.lastEditedAt, draftExpiresAt: response.draftExpiresAt };
}

// A normal upload fills the first rejected slot, including on a full gallery.
// The main slot uses CHAT storage so the server also runs the face check.
export async function uploadGalleryPhoto(owner: UserProfile, file: File, confirm: ConfirmPicture, checkOwner: () => void) {
  checkOwner();
  const fresh = toUserProfile(await ProfileApi.getMine());
  if (fresh.id !== owner.id || fresh.avatarKey !== owner.avatarKey ||
      gallery(fresh)[rejectedSlot(fresh)] !== gallery(owner)[rejectedSlot(owner)]) throw new Error('Your photos changed. Reopen the gallery.');
  const pictures = gallery(fresh);
  const index = rejectedSlot(fresh);
  if (index < 0 && pictures.length >= 6) return null;
  const removed = pictures[index];
  const main = Boolean(removed && removed === fresh.avatarKey);
  checkOwner();
  const key = await ProfileApi.uploadMedia(file, main ? 'CHAT' : 'MATCHING');
  const pictureTransforms = { ...fresh.pictureTransforms };
  const fieldModerationStatus = { ...fresh.fieldModerationStatus };
  if (removed) {
    pictures[index] = key;
    delete pictureTransforms[removed];
    delete fieldModerationStatus[removed];
  } else pictures.push(key);
  const saved = await saveWithFaceCheck(keep => {
    checkOwner();
    const consent = keep ? { keepUnverified: true } : {};
    return main ? ProfileApi.upsertChat({ avatarKey: key, ...consent })
      : ProfileApi.upsertMatching({ pictures, pictureTransforms, ...consent });
  }, confirm);
  if (!saved) return null;
  checkOwner();
  return main ? withAvatar(fresh, key)
    : withSavedGallery({ ...fresh, pictureTransforms, fieldModerationStatus, moderationStatus: 'PENDING_MEDIA' }, pictures);
}

export async function promotePhoto(
  owner: UserProfile, key: string, confirm: ConfirmPicture, checkOwner: () => void, extra?: () => File | null,
): Promise<PictureResult | null> {
  if (!canUsePhoto(owner, key)) return null;
  const preserve = !rejectedPicture(avatarVerdict(owner));
  if (owner.avatarKey && !await confirm(preserve ? 'swap' : 'replace')) return null;
  checkOwner();
  const latest = await ProfileApi.getMine();
  if (latest.matching?.userId !== owner.id) throw new Error('Profile changed');
  const fresh = toUserProfile(latest);
  if (fresh.id !== owner.id || fresh.avatarKey !== owner.avatarKey || !fresh.matchingStatus ||
      rejectedPicture(avatarVerdict(fresh)) !== rejectedPicture(avatarVerdict(owner)) ||
      !canUsePhoto(fresh, key)) throw new Error('Photo no longer available');
  const others = gallery(fresh).filter(p => p !== fresh.avatarKey && p !== key);
  if (!fresh.avatarKey) {
    // The first matching picture is promoted by the service when there is no avatar.
    const saved = await saveWithFaceCheck(keep => {
      checkOwner();
      return ProfileApi.upsertMatching({ pictures: [key, ...others], ...(keep && { keepUnverified: true }) });
    }, confirm);
    if (!saved) return null;
    checkOwner();
    const stored = await ProfileApi.getMine().catch(() => null);
    if (stored?.chat?.userId === owner.id && stored.chat.avatarKey) return { user: toUserProfile(stored) };
    return { user: withSavedGallery(fresh, [key, ...others]) };
  }

  if (preserve) {
    const ok = await saveWithFaceCheck(keep => {
      checkOwner();
      return ProfileApi.upsertChat({ promotePictureKey: key, expectedAvatarKey: fresh.avatarKey,
        ...(keep ? { keepUnverified: true } : {}) });
    }, confirm);
    if (!ok) return null;
    checkOwner();
    const stored = toUserProfile(await ProfileApi.getMine());
    checkOwner();
    if (stored.id !== owner.id || stored.avatarKey === fresh.avatarKey) throw new Error('Refresh your gallery to see the saved photos.');
    return { user: stored };
  }

  // Replacing a rejected main may also need a new third photo.
  // Saving chat deletes its previous image. Prepare both originals first,
  // so failure to preserve the old main can never commit a replacement.
  checkOwner();
  const additional = needsAnotherPhoto(fresh) ? extra?.() : null;
  if (needsAnotherPhoto(fresh) && !additional) throw new Error('Add a photo to keep at least three.');
  const [selected, original] = await Promise.all([
    ProfileApi.downloadPhoto(key),
    additional,
  ]);
  checkOwner();
  const [uploaded, previous] = await Promise.all([
    ProfileApi.uploadMedia(selected, 'CHAT'),
    original ? ProfileApi.uploadMedia(original, 'MATCHING') : undefined,
  ]);
  const edit: GalleryEdit = { source: key, previous };
  const saved = await saveWithFaceCheck(keep => {
    checkOwner();
    return ProfileApi.upsertChat({ avatarKey: uploaded, ...(keep && { keepUnverified: true }) });
  }, confirm);
  if (!saved) return null;
  const updated = withAvatar(fresh, uploaded);
  checkOwner();
  try {
    return { user: await commitGallery(updated, edit) };
  } catch {
    return { user: editedGallery(updated, edit), unfinished: edit };
  }
}
