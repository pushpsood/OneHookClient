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

export function matchingCondition(user: UserProfile) {
  return { editToken: user.matchingStatus ? user.editToken : 'new' };
}

export function sameDraft(before: UserProfile, next: UserProfile) {
  return Boolean(before.matchingStatus) === Boolean(next.matchingStatus)
    && before.editToken?.split('@')[0] === next.editToken?.split('@')[0];
}

// The server alone can prove continuity. Preserve local edits, but never retry on a guessed identity.
export function possibleIdentityRepair(before: UserProfile, next: UserProfile) {
  return before.id === next.id && !!before.matchingStatus && !!next.matchingStatus
    && /^legacy@\d+$/.test(before.editToken ?? '') && !!next.editToken && !sameDraft(before, next);
}

function photoApproved(user: UserProfile, key: string) {
  const verdict = user.fieldModerationStatus?.[key];
  if (key === user.avatarKey) {
    return verdict === 'APPROVED' && !['PENDING_MEDIA', 'PENDING_REVIEW'].includes(user.chatModerationStatus ?? '');
  }
  if (!key.startsWith('media/' + user.id + '/matching/')) return false;
  if (verdict != null) return verdict === 'APPROVED';
  return user.moderationStatus === 'APPROVED' || user.moderationStatus === 'PENDING_TEXT';
}

export function approvedPhotos(user: UserProfile) {
  return gallery(user).filter(key => photoApproved(user, key));
}

// Capture row-level approvals before an optimistic upload switches the row to PENDING_MEDIA.
export function retainedPhotoVerdicts(user: UserProfile) {
  const fields = { ...user.fieldModerationStatus };
  for (const key of approvedPhotos(user)) {
    if (key !== user.avatarKey) fields[key] = 'APPROVED';
  }
  return fields;
}

// The display gallery pins the avatar and hides repeats. A promotion operates on the stored slots.
export function galleryNeedsRepair(user: UserProfile) {
  const stored = user.pictures ?? user.photos ?? [];
  return Boolean((user.avatarKey && stored[0] !== user.avatarKey)
    || new Set(stored).size !== stored.length);
}

// Do not bind an existing edit to a new ID. For an unchanged gallery after a repair,
// send the original precondition once. Only the service can authorize the transition.
function galleryCondition(owner: UserProfile, fresh: UserProfile) {
  if (sameDraft(owner, fresh)) return matchingCondition(fresh);
  if (possibleIdentityRepair(owner, fresh) && /^legacy@[1-9]\d*$/.test(owner.editToken ?? '')
    && Number(owner.editToken?.split('@')[1]) + 1 === Number(fresh.editToken?.split('@')[1])
    && owner.matchingStatus === fresh.matchingStatus && owner.avatarKey === fresh.avatarKey
    && JSON.stringify(owner.pictures ?? owner.photos) === JSON.stringify(fresh.pictures ?? fresh.photos)
    && JSON.stringify(owner.pictureTransforms ?? {}) === JSON.stringify(fresh.pictureTransforms ?? {})) {
    return matchingCondition(owner);
  }
  return undefined;
}

export function canDeletePhoto(user: UserProfile, key: string) {
  const pictures = gallery(user);
  if (user.matchingStatus === 'ACTIVE' && photoApproved(user, key)
    && approvedPhotos(user).length <= minimumPhotos) return false;
  // A delete cannot submit two surviving paths for the same upload.
  const alias = avatarAlias(user);
  if (alias && alias !== key && pictures.includes(alias)) return false;
  return key !== user.avatarKey && pictures.includes(key) && pictures.filter(p =>
    p !== key && !rejectedPicture(p === user.avatarKey ? avatarVerdict(user) : user.fieldModerationStatus?.[p])
  ).length >= minimumPhotos;
}

export function needsAnotherPhoto(user: UserProfile) {
  return rejectedPicture(avatarVerdict(user)) && gallery(user).filter(p =>
    p !== user.avatarKey && !rejectedPicture(user.fieldModerationStatus?.[p])
  ).length < minimumPhotos;
}

function avatarAlias(user: UserProfile) {
  const prefix = 'media/' + user.id + '/chat/';
  return user.avatarKey?.startsWith(prefix)
    ? 'media/' + user.id + '/matching/' + user.avatarKey.slice(prefix.length) : undefined;
}

export function canUsePhoto(user: UserProfile, key: string) {
  if (galleryNeedsRepair(user)) return false;
  const photos = gallery(user);
  const alias = avatarAlias(user);
  if (!key || key === user.avatarKey || key === alias || !photos.includes(key)
    || /\.(mp4|mov|webm|m4v|avi|mkv)([?#]|$)/i.test(key) || !photoApproved(user, key)) return false;
  // When a swap would reuse an existing slot, both copies must be approved and
  // the reduced active gallery must still meet the minimum.
  if (alias && user.avatarKey && photos.includes(alias) && !rejectedPicture(avatarVerdict(user))) {
    return photoApproved(user, user.avatarKey) && photoApproved(user, alias)
      && (user.matchingStatus !== 'ACTIVE' || photos.filter(p =>
        p !== user.avatarKey && !rejectedPicture(user.fieldModerationStatus?.[p])
      ).length >= minimumPhotos);
  }
  return true;
}

export const savedKey = (key: string) => key.replace(/^pending\//, 'media/');

export function pictureError(err: unknown) {
  switch (errorCode(err)) {
    case 'CONFLICT': return 'Your profile changed. Reopen the gallery before editing.';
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
  const fields = retainedPhotoVerdicts(user);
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

export type PictureResult = { user: UserProfile };

// A normal upload fills the first rejected slot, including on a full gallery.
// The main slot uses CHAT storage so the server also runs the face check.
export async function uploadGalleryPhoto(owner: UserProfile, file: File, confirm: ConfirmPicture, checkOwner: () => void) {
  checkOwner();
  const fresh = toUserProfile(await ProfileApi.getMine());
  const condition = galleryCondition(owner, fresh);
  if (fresh.id !== owner.id || !condition || fresh.avatarKey !== owner.avatarKey ||
      gallery(fresh)[rejectedSlot(fresh)] !== gallery(owner)[rejectedSlot(owner)]) throw new Error('Your photos changed. Reopen the gallery.');
  const pictures = gallery(fresh);
  const index = rejectedSlot(fresh);
  if (index < 0 && pictures.length >= 6) return null;
  const removed = pictures[index];
  const main = Boolean(removed && removed === fresh.avatarKey);
  // CHAT has no matching precondition. Refresh this path instead of crossing a draft change.
  if (main && !sameDraft(owner, fresh)) throw new Error('Your photos changed. Reopen the gallery.');
  checkOwner();
  const key = await ProfileApi.uploadMedia(file, main ? 'CHAT' : 'MATCHING');
  const pictureTransforms = { ...fresh.pictureTransforms };
  const fieldModerationStatus = retainedPhotoVerdicts(fresh);
  if (removed) {
    pictures[index] = key;
    delete pictureTransforms[removed];
    delete fieldModerationStatus[removed];
  } else pictures.push(key);
  let revision: Partial<UserProfile> = {};
  const saved = await saveWithFaceCheck(async keep => {
    checkOwner();
    const consent = keep ? { keepUnverified: true } : {};
    if (main) return ProfileApi.upsertChat({ avatarKey: key, ...consent });
    const response = await ProfileApi.upsertMatching({ ...condition, pictures, pictureTransforms, ...consent });
    revision = {
      editToken: response.editToken,
      matchingStatus: response.status,
      lastEditedAt: response.lastEditedAt,
      draftExpiresAt: response.draftExpiresAt,
    };
  }, confirm);
  if (!saved) return null;
  checkOwner();
  return main ? withAvatar(fresh, key)
    : withSavedGallery({ ...fresh, ...revision, pictureTransforms, fieldModerationStatus, moderationStatus: 'PENDING_MEDIA' }, pictures);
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
  const condition = galleryCondition(owner, fresh);
  if (fresh.id !== owner.id || !condition || fresh.avatarKey !== owner.avatarKey || !fresh.matchingStatus ||
      rejectedPicture(avatarVerdict(fresh)) !== rejectedPicture(avatarVerdict(owner)) ||
      !canUsePhoto(fresh, key)) throw new Error('Photo no longer available');
  const others = gallery(fresh).filter(p => p !== fresh.avatarKey && p !== key);
  if (!fresh.avatarKey) {
    // The first matching picture is promoted by the service when there is no avatar.
    const saved = await saveWithFaceCheck(keep => {
      checkOwner();
      return ProfileApi.upsertMatching({ ...condition, pictures: [key, ...others], ...(keep && { keepUnverified: true }) });
    }, confirm);
    if (!saved) return null;
    checkOwner();
    const stored = await ProfileApi.getMine().catch(() => null);
    if (stored?.chat?.userId === owner.id && stored.chat.avatarKey) return { user: toUserProfile(stored) };
    return { user: withSavedGallery(fresh, [key, ...others]) };
  }

  // The server moves both originals, their crops and verdicts under one revision.
  const additional = needsAnotherPhoto(fresh) ? extra?.() : null;
  if (needsAnotherPhoto(fresh) && !additional) throw new Error('Add a photo to keep at least three.');
  checkOwner();
  const upload = additional ? await ProfileApi.uploadMedia(additional, 'MATCHING') : undefined;
  const saved = await saveWithFaceCheck(keep => {
    checkOwner();
    return ProfileApi.upsertMatching({
      ...condition, promotePicture: key,
      ...(upload && { pictures: [upload] }), ...(keep && { keepUnverified: true }),
    });
  }, confirm);
  if (!saved) return null;
  checkOwner();
  const stored = await ProfileApi.getMine();
  checkOwner();
  if (stored.chat?.userId !== owner.id || stored.matching?.userId !== owner.id) throw new Error('Profile changed');
  return { user: toUserProfile(stored) };
}
