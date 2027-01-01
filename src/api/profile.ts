import { isMatchingCreate, requireSaveReceipt } from '../lib/profile-receipt';
import { takePhotoLink } from './photo-link';
import { transfer } from '../lib/request-recovery';
import { sdkClient } from './sdk-client';
import type {
  ChatProfile,
  ChatProfileUpdateRequest,
  MatchingProfile,
  MatchingProfileUpdateRequest,
  MatchingProfileUpsertResponse,
  MediaPurpose,
  MediaUploadUrlResponse,
  MyProfileResponse,
} from 'onehook-api-client';
import { prepareProfileUpload } from '../utils/profile-upload';
import { setCachedMediaPreview, blobToDataUrl, mediaScope } from '../utils/profile-image';
import { mediaKeyOwner, refreshViewPass, viewPasses, withViewPass } from '../lib/view-pass';
import { isNotFound } from '../lib/api-errors';
import { PROMPT_PRESETS, promptKey } from '../lib/written-prompts';

/** Fields added by the Gamma SDK, absent on older servers and older SDK readers. */
type MatchingSave = MatchingProfileUpsertResponse & {
  editToken?: string; baseEditToken?: string; operationId?: string;
};
type OwnerSaveInfo = {
  privateSubmissions?: import('../types').PrivateSubmission[];
  matchingSetup?: { promotablePictures?: string[]; galleryApproved?: boolean; gaps?: unknown[] };
  matchingReceipts?: Array<{
    operationId?: string; baseEditToken?: string; editToken?: string;
    outcome?: string; assignedAvatarKey?: string; avatarReview?: string;
  }>;
};

/**
 * Profile service wrapper.
 *
 * Design (OneHookBackend/docs/chat-only-profiles.md §8.1, §9.2): every account has a CHAT profile
 * (`PUT /profile/chat`: display name, avatar, birth date) and may have a MATCHING profile
 * (`PUT /profile/matching`: everything else, including the optional birth time and place), which
 * stays a DRAFT until matching is turned on in
 * State. Both are patch-merges (only non-null fields overwrite). The owner reads both with
 * `GET /profile`; another member's profile needs a view pass (see lib/view-pass.ts). Media is
 * uploaded to a presigned URL with a `purpose` (CHAT or MATCHING; only matching media is erased when
 * matching is turned off) and moderated asynchronously.
 */
export const ProfileApi = {
  discardCorrection: async (scope: 'CHAT' | 'MATCHING', editToken: string, discardSubmissionId: string) => {
    const request = { editToken, discardSubmissionId };
    if (scope === 'CHAT') await sdkClient.upsertChatProfile(request);
    else await sdkClient.upsertMatchingProfile(request);
  },

  searchPlaces: async (q: string) => {
    const response = await sdkClient.searchPlaces({ q, lang: navigator.language });
    return (response.places ?? []).flatMap(({ placeId, label }) =>
      placeId && label?.trim() && label.length <= 200 ? [{ placeId, label: label.trim() }] : []
    );
  },

  getPlace: (placeId: string) =>
    sdkClient.getPlace({ placeId, lang: navigator.language }),

  /** The caller's own chat profile and, when one exists, matching profile. 404 before either exists. */
  getMine: async (): Promise<MyProfileResponse & OwnerSaveInfo> => {
    return sdkClient.getMyProfile({});
  },

  /**
   * Creates or updates the chat profile. `birthDetails` is only `{ date }`: required on creation, then
   * immutable (a provisional date may be replaced once). Birth time and place go on the matching profile.
   */
  upsertChat: async (data: ChatProfileUpdateRequest & { editToken?: string; clearAvatar?: boolean }) => {
    return sdkClient.upsertChatProfile(data);
  },

  /**
   * Creates or updates the matching profile. It stays a DRAFT (erased after 30 days without edits)
   * until matching is turned on. 409 MATCHING_ERASING while an opt-out is still erasing.
   * `birthTimePlace`: omitted keeps what is stored, an object replaces it whole, `{}` clears it.
   */
  upsertMatching: async (data: Omit<MatchingProfileUpdateRequest, 'openers' | 'socialLinks' | 'editToken'> & {
    editToken?: string;
    promotePicture?: string;
    operationId?: string;
    clearFields?: string[];
  }): Promise<MatchingSave> => {
    if (data.prompts?.some(prompt => !prompt?.promptId?.trim() || !prompt.answer?.trim())) {
      throw new Error('Answer each prompt or remove it before saving.');
    }
    if (data.prompts?.some(prompt => !PROMPT_PRESETS.some(p => p.id === promptKey(prompt.promptId)))) {
      throw new Error('Choose a question from the OneHook prompts.');
    }
    const input = { ...data, editToken: data.editToken };
    const cleared = new Set(input.clearFields);
    for (const name of [
      'bio', 'work', 'education', 'hometown', 'currentLocation', 'audioPrompt', 'relationshipType',
      'wantsKids', 'familyPlans', 'smokingStatus', 'drinkingStatus', 'cannabisStatus', 'drugsStatus',
      'religion', 'starSign', 'exercise', 'educationLevel', 'politicalView',
    ] as const) {
      if (input[name] !== '') continue;
      delete input[name];
      if (!isMatchingCreate(data.editToken)) cleared.add(name);
    }
    if (cleared.size) input.clearFields = [...cleared];
    if (isMatchingCreate(data.editToken)) input.operationId ??= crypto.randomUUID();
    const response: MatchingSave = await sdkClient.upsertMatchingProfile(input);
    requireSaveReceipt(input, response);
    return response;
  },

  /** A hook partner's (or an unlocked request sender's) chat profile, through a State pass. */
  getChat: async (userId: string): Promise<ChatProfile> => {
    return withViewPass('profile.chat', userId, (viewPass) => sdkClient.getChatProfile({ userId, viewPass }));
  },

  /** Another matching member's matching profile, through a Matching pass (discover page or likes). */
  getMatching: async (userId: string): Promise<MatchingProfile> => {
    return withViewPass('profile.matching', userId, (viewPass) =>
      sdkClient.getMatchingProfile({ userId, viewPass })
    );
  },

  delete: async (userId: string) => {
    return sdkClient.deleteProfile({ userId });
  },

  /** Requests a presigned S3 upload URL for media of the given purpose. */
  getUploadUrl: async (
    contentType: string,
    contentLength: number,
    purpose: MediaPurpose
  ): Promise<MediaUploadUrlResponse> => {
    return sdkClient.generateUploadUrl({ contentType, contentLength, purpose });
  },

  /**
   * A short-lived presigned GET URL for a private media object. Another member's media needs the pass
   * of the profile it belongs to (`media/{u}/chat/...` a chat pass, `media/{u}/matching/...` a
   * matching pass); one's own media needs none. A 404 refreshes the pass once and retries.
   */
  getDownloadUrl: async (key: string, photoSize?: string, cardPass?: string): Promise<{ downloadUrl: string; expiresInSeconds: number; photoSize?: string; discoveryUrl?: string }> => {
    const owner = mediaKeyOwner(key);
    const read = async (viewPass: string | undefined) => {
      const res = await sdkClient.generateDownloadUrl({ key, viewPass, photoSize });
      return { discoveryUrl: takePhotoLink(res), photoSize: res.photoSize, downloadUrl: String(res.downloadUrl), expiresInSeconds: Number(res.expiresInSeconds ?? 0) };
    };
    // A suggestion is short-lived. Never refresh its pass through Matching or contacts.
    if (cardPass) return read(cardPass);
    const passFor = () => owner?.aud
      ? viewPasses.passFor(owner.aud, owner.ownerId)
        ?? (owner.aud === 'profile.chat' ? viewPasses.passFor('profile.matching', owner.ownerId) : undefined)
      : undefined;
    try {
      return await read(passFor());
    } catch (err) {
      if (!isNotFound(err) || !owner?.aud) throw err;
      await refreshViewPass(owner.aud, [owner.ownerId]);
      const pass = passFor();
      if (!pass) throw err;
      return read(pass);
    }
  },

  /** Signed object GETs only. An expired cached URL can consume one retry to renew its signature. */
  downloadMedia: async (key: string, initial?: string, signal?: AbortSignal): Promise<Blob> => {
    const viewer = mediaScope();
    let downloadUrl = initial || (await ProfileApi.getDownloadUrl(key)).downloadUrl;
    const response = await transfer(() => {
      if (new URL(downloadUrl).protocol !== 'https:' || viewer !== mediaScope()) throw new Error('Invalid media URL');
      return fetch(downloadUrl, { credentials: 'omit', signal });
    }, signal, async () => {
      if (!initial || viewer !== mediaScope()) return false;
      const fresh = await ProfileApi.getDownloadUrl(key);
      if (fresh.downloadUrl === downloadUrl || viewer !== mediaScope()) return false;
      downloadUrl = fresh.downloadUrl;
      setCachedMediaPreview(key, downloadUrl, fresh.expiresInSeconds, viewer);
      return true;
    });
    if (!response.ok || viewer !== mediaScope()) throw new Error('Media download failed');
    return response.blob();
  },

  /** The original bytes of an existing picture, before display-only crops and zoom. */
  downloadPhoto: async (key: string): Promise<Blob> => {
    const file = await ProfileApi.downloadMedia(key);
    if (!file.size || file.size > 10 * 1024 * 1024 || !file.type.startsWith('image/')) {
      throw new Error('Not an available image');
    }
    return file;
  },

  /**
   * Uploads a media file end-to-end: obtains a presigned URL for `purpose`, POSTs or PUTs the bytes to
   * S3, caches the local preview, and returns the object key to store on the profile of that purpose.
   */
  uploadMedia: async (file: Blob, purpose: MediaPurpose): Promise<string> => {
    if (/^audio\/(x-)?m4a\b/i.test(file.type)) file = file.slice(0, file.size, 'audio/mp4');
    file = await prepareProfileUpload(file);
    const contentType = file.type;
    if (!file.size || !/^(image|audio|video)\//i.test(contentType)
        || (purpose === 'CHAT' && !contentType.startsWith('image/'))) {
      throw new Error(purpose === 'CHAT' ? 'Choose a photo for your avatar.' : 'Choose a supported photo, video or recording.');
    }

    const contentLength = file.size;
    const { uploadUrl, objectKey, formData } = await ProfileApi.getUploadUrl(contentType, contentLength, purpose);
    if (!uploadUrl || !objectKey) throw new Error('Media upload is unavailable. Please try again.');

    // Cache local data preview immediately for instantaneous rendering in UI
    try {
      const dataUrl = await blobToDataUrl(file);
      setCachedMediaPreview(objectKey, dataUrl);
    } catch (e) {
      console.warn('Could not generate data URL preview:', e);
    }

    if (formData && Object.keys(formData).length > 0) {
      const data = new FormData();
      // Ensure all signature and policy fields are added BEFORE the file payload
      for (const [key, value] of Object.entries(formData)) {
        data.append(key, value as string);
      }
      data.append('file', file);

      const res = await transfer(() => fetch(uploadUrl, {
        method: 'POST',
        body: data,
      }));

      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        console.error('S3 POST upload failed:', res.status, errorText);
        throw new Error(`Media upload failed with status ${res.status}: ${errorText}`);
      }
    } else {
      const res = await transfer(() => fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: file,
      }));

      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        console.error('S3 PUT upload failed:', res.status, errorText);
        throw new Error(`Media upload failed with status ${res.status}: ${errorText}`);
      }
    }

    return objectKey;
  },
};
