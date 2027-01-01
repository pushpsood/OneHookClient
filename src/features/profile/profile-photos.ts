import { containsEdit } from '../../lib/profile-receipt';
import { ProfileApi } from '../../api/profile';
import { errorCode, errorStatus } from '../../lib/api-errors';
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
  // After erasure the owner CHAT token carries a fresh creation token.
  return { editToken: user.matchingStatus ? user.editToken : (user.chatEditToken?.split('~')[1] ?? 'new') };
}

export function sameDraft(before: UserProfile, next: UserProfile) {
  if (!before.matchingStatus && !next.matchingStatus) {
    return matchingCondition(before).editToken === matchingCondition(next).editToken;
  }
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

// Mirror the server's ownership, upload identity and shrinking-gallery checks.
// Never silently discard a distinct historical CHAT photo to make the request valid.
export function orderProblem(user: UserProfile, keys: string[]) {
  const prefix = 'media/' + user.id + '/matching/';
  if (keys.some(key => key !== user.avatarKey && (!key.startsWith(prefix) || key.length === prefix.length
    || key.includes('..') || key.includes('//')))) {
    return 'An older photo cannot be saved in this gallery. Remove or replace it first.';
  }
  const alias = avatarAlias(user);
  const canonical = keys.filter(key => key !== alias);
  if (canonical.length > 6 || !canonical.length) return 'Choose between one and six different photos.';
  const before = user.avatarKey ? gallery(user) : user.pictures ?? user.photos ?? [];
  if (canonical.length < before.length) {
    const usable = canonical.filter(key => !rejectedPicture(
      key === user.avatarKey ? avatarVerdict(user) : user.fieldModerationStatus?.[key]));
    if (usable.length < minimumPhotos) return 'Add another photo to keep at least three usable photos.';
    if (user.matchingStatus === 'ACTIVE' && canonical.filter(key => photoApproved(user, key)).length
      < Math.min(minimumPhotos, approvedPhotos(user).length)) {
      return 'Wait for the replacement photo to be approved before saving this order.';
    }
  }
  if (alias && keys.includes(alias) && user.avatarKey && user.pictureTransforms?.[alias]
    && user.pictureTransforms[user.avatarKey] && user.pictureTransforms[alias] !== user.pictureTransforms[user.avatarKey]) {
    return 'Two copies of the main photo have different crops. Remove the extra copy before saving.';
  }
  return undefined;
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

export type PicturePrompt = 'swap' | 'replace' | 'mismatch' | 'first';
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
  const alias = avatarAlias(user);
  const pictures = keys.map(savedKey).filter(key => key !== alias);
  const fields = { ...user.fieldModerationStatus };
  const transforms = { ...user.pictureTransforms };
  if (alias && user.avatarKey && keys.includes(alias)) {
    if (transforms[alias]) transforms[user.avatarKey] = transforms[alias];
    delete transforms[alias];
    delete fields[alias];
  }
  for (const key of keys) if (key.startsWith('pending/')) fields[savedKey(key)] = 'PENDING';
  const updated = { ...user, pictures, photos: pictures, pictureTransforms: transforms, fieldModerationStatus: fields };
  if (user.avatarKey || user.chatProfileSaved === false || !pictures.length) return updated;
  const first = pictures[0];
  const avatar = first.replace(/^media\/([^/]+)\/matching\//, 'media/$1/chat/');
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
    if (main) return ProfileApi.upsertChat({ editToken: fresh.chatEditToken, avatarKey: key, ...consent });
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
  // Match the same request across face confirmation, response loss and the owner read.
  // A legacy SDK cannot deserialize receipts. Do not guess a lost result for those clients.
  const operationId = latest.matchingSetup ? crypto.randomUUID() : undefined;
  if (operationId && fresh.avatarKey && !latest.matchingSetup?.promotablePictures?.includes(key)) {
    throw new Error('Photo no longer available');
  }
  const submit = (input: Parameters<typeof ProfileApi.upsertMatching>[0]) =>
    saveWithFaceCheck(async keep => {
      checkOwner();
      try {
        await ProfileApi.upsertMatching({
          ...condition, ...input, ...(operationId && { operationId }), ...(keep && { keepUnverified: true }),
        });
      } catch (err) {
        const status = errorStatus(err);
        if (!operationId || errorCode(err) || (status && status < 500)) throw err;
        // The write may have committed before the transport failed. Verify without resubmitting.
      }
    }, confirm);
  // Both operations copy the selected object into CHAT. A lost read, another avatar or
  // another draft cannot confirm the assignment. Keep the actual review verdict from the owner read.
  const confirmPromotion = async () => {
    const stored = await ProfileApi.getMine();
    checkOwner();
    const promoted = key.replace(/^media\/([^/]+)\/matching\//, 'media/$1/chat/');
    if (stored.chat?.userId !== owner.id || stored.matching?.userId !== owner.id
      || stored.chat.avatarKey !== promoted || stored.matching.pictures?.[0] !== promoted) {
      throw new Error('Profile changed');
    }
    const confirmed = toUserProfile(stored);
    if (operationId) {
      const receipts = stored.matchingReceipts?.filter(item => item.operationId === operationId);
      const receipt = receipts?.[0];
      const field = stored.chat.fieldModerationStatus?.[promoted];
      const review = rejectedPicture(field) ? 'REJECTED'
        : field === 'APPROVED' && !['PENDING_REVIEW','PENDING_MEDIA'].includes(stored.chat.moderationStatus ?? '')
          ? 'APPROVED' : 'PENDING';
      if (receipts?.length !== 1 || !receipt || receipt.outcome !== 'COMMITTED'
        || !condition.editToken || receipt.baseEditToken !== condition.editToken
        || !containsEdit(condition.editToken, receipt.editToken, confirmed.editToken)
        || receipt.assignedAvatarKey !== promoted || !['PENDING', 'APPROVED', 'REJECTED'].includes(receipt.avatarReview ?? '')
        || review !== receipt.avatarReview) {
        throw new Error('Profile changed');
      }
      if (receipt.avatarReview === 'PENDING') {
        confirmed.fieldModerationStatus = { ...confirmed.fieldModerationStatus, [promoted]: 'PENDING' };
      }
    }
    if (!sameDraft(fresh, confirmed)) throw new Error('Profile changed');
    return { user: confirmed };
  };
  if (!fresh.avatarKey) {
    // The first matching picture is promoted by the service when there is no avatar.
    const saved = await submit({ pictures: [key, ...others] });
    if (!saved) return null;
    checkOwner();
    return confirmPromotion();
  }

  // The server moves both originals, their crops and verdicts under one revision.
  const additional = needsAnotherPhoto(fresh) ? extra?.() : null;
  if (needsAnotherPhoto(fresh) && !additional) throw new Error('Add a photo to keep at least three.');
  checkOwner();
  const upload = additional ? await ProfileApi.uploadMedia(additional, 'MATCHING') : undefined;
  const saved = await submit({ promotePicture: key, ...(upload && { pictures: [upload] }) });
  if (!saved) return null;
  checkOwner();
  return confirmPromotion();
}
