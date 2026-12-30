import { GENDER_OPTIONS, RELATIONSHIP_OPTIONS, WANTS_KIDS_OPTIONS, FAMILY_PLANS_OPTIONS, SMOKING_OPTIONS, DRINKING_OPTIONS, RELIGION_OPTIONS, STAR_SIGNS, INTEREST_ENUM_MAP, LANGUAGE_PRESETS } from './choice-options';
import { MatchPreferencesDialog } from '../discovery/MatchPreferencesDialog';
import { useMatching } from '../matching/controls';
import React, {
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from 'react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import {
  Plus,
  Trash2,
  Image as ImageIcon,
  GripVertical,
  Volume2,
  Play,
  Pause,
  Mic,
  MapPin,
  Sparkles,
  AudioLines,
  MessageSquareText,
  Check,
  Heart,
  User,
} from 'lucide-react';
import { SubscriptionTier, type UserProfile } from '../../types';
import { ProfileApi } from '../../api/profile';
import { matchingSetupFields } from './matching-setup';
import { CitySearch } from '../../components/profile/CitySearch';
import { ChatProfileCard, chatDetails, saveChatDetails, type ChatEdits } from './ChatProfileCard';
import { toUserProfile } from '../../lib/profile-model';
import {
  approvedPhotos,
  avatarVerdict,
  canDeletePhoto,
  canUsePhoto,
  gallery,
  galleryNeedsRepair,
  orderProblem,
  saveWithFaceCheck,
  withSavedGallery,
  retainedPhotoVerdicts,
  matchingCondition,
  minimumPhotos,
  needsAnotherPhoto,
  pictureError,
  possibleIdentityRepair,
  promotePhoto,
  rejectedPicture,
  rejectedSlot,
  sameDraft,
  uploadGalleryPhoto,
} from './profile-photos';
import { usePictureConfirmation } from './usePictureConfirmation';
import { ICON_SECTION } from '../../lib/icon-tokens';
import {
  BirthTimePlaceFields,
  birthTimePlaceUpdate,
  fromApiBirthTimePlace,
  type BirthTimePlace,
} from '../../components/onboarding/BirthTimePlaceFields';
import { hasDiscoveryAccess } from '../../lib/app-mode';
import { errorCode, errorMessage, isNotFound } from '../../lib/api-errors';
import { MATCHING_COPY, draftNotice, gapCopy, useMatchingMode } from '../settings/matching-mode';
import { useAppStore } from '../../store/app-store';
import { useToast } from '../../components/common/Toast';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { ProfilePhoto } from '../../components/common/ProfileMedia';
import { ownerModeration } from '../../lib/profile-model';
import { useVoiceSource } from '../../utils/media-url';
import { ModerationBadge } from '../../components/ui/ModerationBadge';
import { AudioRecorder } from '../../components/profile/AudioRecorder';
import { ProfileWorkspace } from './ProfileWorkspace';
import type { DiscoveryProfileData } from '../discovery/DiscoveryCard';
import { PhotoStatsBadge, useMyPhotoStats } from '../../components/profile/PhotoStatsBadge';
import { usePhotoLightbox } from '../../components/common/PhotoLightbox';
import { isHeicFile } from '../../lib/heic-to-jpeg';
import { ANSWER_LIMIT, MAX_PROMPTS, PROMPT_PRESETS, promptKey, promptTitle } from '../../lib/written-prompts';
import { UiElement, trackProps, trackUi, Screen } from '../../lib/analytics/analytics';

// The save helper has already told the member how to recover from this failure.
class ExplainedSaveError extends Error {}

// A blank field is a choice the member has not made. Keep it out of both the
// Discovery preview and unrelated profile writes, including after an account switch.
function basicFields(user: UserProfile) {
  return {
    bio: user.bio || '',
    work: user.work || '',
    education: user.education || '',
    hometown: user.hometown || '',
    currentLocation: user.currentLocation || '',
    height: user.height ? String(user.height) : '',
  };
}

function optionalFields(user: UserProfile) {
  return {
    relationshipType: user.relationshipType ?? '',
    wantsKids: user.wantsKids ?? '',
    familyPlans: user.familyPlans ?? '',
    smoking: user.smokingStatus ?? '',
    drinking: user.drinkingStatus ?? '',
    religion: user.religion ?? '',
    starSign: user.starSign ?? '',
  };
}

function interestLabels(user: UserProfile) {
  return [...new Set(user.interests ?? [])].map((value) =>
    Object.keys(INTEREST_ENUM_MAP).find((key) => INTEREST_ENUM_MAP[key] === value) ?? value
  );
}

const INTEREST_PRESETS = Object.keys(INTEREST_ENUM_MAP);

/**
 * The member's own profiles (docs/chat-only-profiles.md §8.1). The chat profile (name, age, avatar)
 * is always here. The matching profile editor appears once the member has one (a DRAFT or ACTIVE) or
 * starts building one; a chat-only member is never asked for matching fields, and nothing on this page
 * calls /matching/* unless their matching is ON.
 */
export function ProfileView({
  user,
  onSaved,
  onOpenSettings,
  openMatchingBuilder,
  onMatchingBuilderOpened,
  onMatchingChanged,
}: {
  key?: string;
  user: UserProfile;
  /** Re-read `GET /profile` after a save (moderation state, draft clock). */
  onSaved?: () => unknown;
  onOpenSettings?: () => void;
  /** Open with the matching profile builder showing (a "Turn on matching" entry elsewhere). */
  openMatchingBuilder?: boolean;
  /** Called once the builder was opened for {@link openMatchingBuilder}. */
  onMatchingBuilderOpened?: () => void;
  /** Re-read state and profile when matching is enabled from Profile. */
  onMatchingChanged?: () => Promise<void> | void;
}) {
  const { userState, setCurrentUser } = useAppStore();
  const {controls} = useMatching();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const discoveryEligible = hasDiscoveryAccess(userState);
  const erasing = userState?.matching.status === 'ERASING';
  const hasMatchingProfile = Boolean(user.matchingStatus);
  const [building, setBuilding] = useState(Boolean(openMatchingBuilder && (discoveryEligible || hasMatchingProfile)));
  const showEditor = !erasing && (hasMatchingProfile || building);
  const matchingSectionRef = useRef<HTMLDivElement | null>(null);
  // The matching profile builder: available for the eligible tier.
  const showMatchingBuilder = () => {
    if (!discoveryEligible && !hasMatchingProfile) return;
    setBuilding(true);
    requestAnimationFrame(() => matchingSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
  };
  useEffect(() => {
    if (!openMatchingBuilder) return;
    showMatchingBuilder();
    onMatchingBuilderOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openMatchingBuilder]);
  const matchingMode = useMatchingMode(user.id, async () => {
    if (onMatchingChanged) {
      await onMatchingChanged();
    } else {
      await onSaved?.();
    }
  });
  const [enableMessage, setEnableMessage] = useState<string | null>(null);
  const tier = userState?.subscriptionTier ?? user.subscriptionTier ?? SubscriptionTier.MUST;
  const interestLimit = tier === SubscriptionTier.INFINITY ? 15 : tier === SubscriptionTier.SUPER ? 6 : 3;
  const { showToast } = useToast();
  const fieldStatus = user.fieldModerationStatus || {};

  // Owner-only photo stats (identity from the JWT server-side) + full-screen viewer for own photos.
  // No trackContext: the owner's own full-screen opens are not counted.
  const photoStats = useMyPhotoStats(user.pictures);

  const bioField = useRef<HTMLTextAreaElement>(null);
  const voiceSection = useRef<HTMLElement>(null);
  const promptsSection = useRef<HTMLElement>(null);
  const interestsSection = useRef<HTMLDivElement>(null);
  const photosSection = useRef<HTMLElement>(null);
  const [changingPicture, setChangingPicture] = useState<string | null>(null);
  const [unconfirmedOrder, setUnconfirmedOrder] = useState<UserProfile>();
  const [chatBusy, setChatBusy] = useState(false);
  const { confirm, dialog, extraPhoto } = usePictureConfirmation(user.id, changingPicture,
    user.pictureTransforms?.[changingPicture ?? ''], needsAnotherPhoto(user));
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const replaceRejected = rejectedSlot(user) >= 0;
  const [resolvingCities, setResolvingCities] = useState(0);
  const [resolvingBirthplace, setResolvingBirthplace] = useState(false);
  const [saving, setSaving] = useState<'chat' | 'matching' | null>(null);
  const savingProfile = saving !== null;
  const [chatDraft, setChatDraft] = useState<{ id: string; edits: ChatEdits }>();
  const chatEdits = chatDraft?.id === user.id ? chatDraft.edits : {};
  const chat = chatDetails(user, chatEdits);
  useEffect(() => setChatDraft(undefined), [user.id]);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [showAudioRecorder, setShowAudioRecorder] = useState(false);

  // The server mirrors the chat avatar at index zero. All photo actions persist immediately.
  const photos = gallery(user);
  const repairProblem = orderProblem(user, photos);
  const createsAvatar = !user.avatarKey && user.chatProfileSaved !== false;
  const pendingOrder = unconfirmedOrder === user;
  const photoBusy = Boolean(pendingOrder || changingPicture || uploadingPhoto || savingProfile || chatBusy || uploadingAudio);
  const hasApproved = photos.some(photo => canUsePhoto(user, photo));
  const ownStillPhotos = photos.filter((p) => !/\.(mp4|mov|webm|m4v)$/i.test(p));
  const { open: openOwnPhotoAt, lightbox: ownPhotoLightbox } = usePhotoLightbox({
    photos: ownStillPhotos,
    profileMedia: { transforms: user.pictureTransforms, videos: new Set() },
    ownerStats: photoStats,
    ownerName: user.displayName || user.name || 'Your profile',
  });
  const openOwnPhoto = (gridIndex: number) => {
    const i = ownStillPhotos.indexOf(photos[gridIndex]);
    if (i >= 0) openOwnPhotoAt(i);
  };

  const [audioPromptKey, setAudioPromptKey] = useState<string>(user.audioPrompt || '');
  const effectiveModerationStatus = ownerModeration(user, uploadingAudio);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string>('');
  const voice = useVoiceSource(audioPromptKey, audioPreviewUrl);
  useEffect(() => () => {
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
  }, [audioPreviewUrl]);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previousUser = useRef<UserProfile | undefined>(undefined);
  const detailBase = useRef(user);
  const lookupScope = useRef(0);
  const scope = lookupScope.current;
  const [reviewCreation, setReviewCreation] = useState(false);

  const [promptsList, setPromptsList] = useState(user.prompts ?? []);
  const [selectedPrompt, setSelectedPrompt] = useState<string>();
  const [newPromptAnswer, setNewPromptAnswer] = useState('');
  const availablePrompts = PROMPT_PRESETS.map(p => p.id).filter(id => !promptsList.some(p => promptKey(p.promptId) === id));
  const unavailablePrompt = !!selectedPrompt && (!availablePrompts.includes(selectedPrompt) || promptsList.length >= MAX_PROMPTS);
  const newPromptId = selectedPrompt ?? availablePrompts[0];
  const canAddPrompt = Boolean(newPromptId && promptsList.length < MAX_PROMPTS);
  const promptsToSave = canAddPrompt && !unavailablePrompt && newPromptAnswer.trim()
    ? [...promptsList, { promptId: newPromptId, answer: newPromptAnswer.trim() }]
    : promptsList;

  const [gender, setGender] = useState(user.gender ?? '');
  const [interestedInGenders, setInterestedInGenders] = useState<string[]>(
    user.interestedIn ?? []
  );

  const [basic, setBasic] = useState(() => basicFields(user));

  // Age comes from the chat profile's birth date (edited in ChatProfileCard).
  const displayAge = chat.age;

  const [optional, setOptional] = useState(() => optionalFields(user));
  const [selectedInterests, setSelectedInterests] = useState(() => interestLabels(user));
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>(user.languages ?? []);

  // Optional birth time and place: matching-profile only (owner only, erased with it).
  const [birthTimePlace, setBirthTimePlace] = useState<BirthTimePlace>(
    fromApiBirthTimePlace(user.birthTimePlace)
  );

  const base = detailBase.current;
  const hasEdits = resolvingCities > 0 || resolvingBirthplace || selectedPrompt !== undefined
    || newPromptAnswer.length > 0 || JSON.stringify([
      basic, gender, interestedInGenders, promptsList, optional, selectedInterests, selectedLanguages, birthTimePlace,
    ]) !== JSON.stringify([
      basicFields(base), base.gender ?? '', base.interestedIn ?? [], base.prompts ?? [],
      optionalFields(base), interestLabels(base), base.languages ?? [], fromApiBirthTimePlace(base.birthTimePlace),
    ]);

  useEffect(() => {
    if (!user) return;
    const previous = previousUser.current;
    previousUser.current = user;
    const continuing = previous?.id === user.id &&
      (sameDraft(previous, user) || possibleIdentityRepair(previous, user) || !previous.matchingStatus);
    // A clean editor adopts the whole snapshot, including its write condition. A dirty editor
    // retains the base it was edited against, even across an apparent ID-only repair.
    if (continuing && (base.editToken === user.editToken || hasEdits)) {
      // Only a local create receipt may advance an unsaved form from "new" to a draft.
      if (!base.matchingStatus && user.matchingStatus) setReviewCreation(true);
      // Reconcile moderation removals without discarding unsaved edits to other fields.
      if (previous.audioPrompt && !user.audioPrompt && audioPromptKey === previous.audioPrompt) {
        setAudioPromptKey('');
        setAudioPreviewUrl('');
        setIsPlayingAudio(false);
      }
      // Move untouched fields and their comparison values together. Keep the original
      // precondition for in-flight selections and for every field edited by the member.
      const baseline = { ...base };
      const next = { ...basic };
      for (const key of ['bio', 'work', 'education', 'hometown', 'currentLocation'] as const) {
        if (previous[key] && !user[key] && basic[key] === base[key]
          && !(resolvingCities && (key === 'currentLocation' || key === 'hometown'))) {
          next[key] = '';
          baseline[key] = undefined;
        }
      }
      if (JSON.stringify(promptsList) === JSON.stringify(base.prompts ?? [])) {
        baseline.prompts = user.prompts;
        setPromptsList(user.prompts ?? []);
      }
      detailBase.current = baseline;
      setBasic(next);
      return;
    }
    if (!continuing && (previous || base.id !== user.id || !sameDraft(base, user))) {
      ++lookupScope.current;
      setResolvingCities(0);
      setResolvingBirthplace(false);
    }
    setReviewCreation(false);
    // Discard all local edits when the draft is erased or replaced.
    if (!continuing && previous?.id === user.id && previous.matchingStatus) {
      setBuilding(false);
      setShowAudioRecorder(false);
    }
    detailBase.current = user;
    setAudioPreviewUrl('');
    setAudioPromptKey(user.audioPrompt || '');
    setPromptsList(user.prompts ?? []);
    setNewPromptAnswer('');
    setSelectedPrompt(undefined);
    setGender(user.gender ?? '');
    setInterestedInGenders(
      user.interestedIn ?? []
    );

    setBasic(basicFields(user));
    setOptional(optionalFields(user));
    setSelectedInterests(interestLabels(user));
    setSelectedLanguages(user.languages ?? []);
    setBirthTimePlace(fromApiBirthTimePlace(user.birthTimePlace));
  }, [user]);

  const toggleInterestedIn = (val: string) => {
    setInterestedInGenders((prev) =>
      prev.includes(val) ? (prev.length > 1 ? prev.filter((g) => g !== val) : prev) : [...prev, val]
    );
  };

  const toggleInterest = (interest: string) => {
    if (!selectedInterests.includes(interest) && selectedInterests.length >= interestLimit) {
      showToast(`Your plan allows up to ${interestLimit} interests.`, 'error');
      return;
    }
    setSelectedInterests((prev) =>
      prev.includes(interest) ? prev.filter((i) => i !== interest) : [...prev, interest]
    );
  };

  const toggleLanguage = (lang: string) => {
    setSelectedLanguages((prev) =>
      prev.includes(lang) ? prev.filter((l) => l !== lang) : [...prev, lang]
    );
  };

  const addPrompt = () => {
    if (!canAddPrompt || unavailablePrompt || !newPromptAnswer.trim()) return;
    setPromptsList(promptsToSave);
    setSelectedPrompt(undefined);
    setNewPromptAnswer('');
  };

  const removePrompt = (promptId: string) => {
    setPromptsList((prev) => prev.filter((p) => p.promptId !== promptId));
  };

  const numberOrUndefined = (value: string) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 50 && parsed <= 275 ? parsed : undefined;
  };

  // The current store revision guards the async operation. The form's (possibly older)
  // revision separately guards the server write. A response never crosses either owner.
  const checkOwner = (expected = user) => {
    const { currentUser, userState } = useAppStore.getState();
    if (!currentUser || currentUser.id !== expected.id || currentUser.editToken !== expected.editToken
      || currentUser.matchingStatus !== expected.matchingStatus || currentUser.avatarKey !== expected.avatarKey
      || userState?.matching.status === 'ERASING') {
      showToast('Your profile changed while saving. Review the latest version before editing again.', 'error');
      throw new ExplainedSaveError('Profile changed');
    }
    return currentUser;
  };

  const acceptLocalCreation = (saved: UserProfile) => {
    if (!user.matchingStatus && !detailBase.current.matchingStatus && saved.matchingStatus && saved.editToken) {
      detailBase.current = { ...detailBase.current, matchingStatus: saved.matchingStatus, editToken: saved.editToken };
    }
  };

  /**
   * `PUT /profile/matching` (a patch-merge). It stays a DRAFT until matching is turned on; every edit
   * restarts the draft's 30-day clock, which the response carries.
   */
  const saveMatching = async (patch: Parameters<typeof ProfileApi.upsertMatching>[0], base = user) => {
    const write = (owner: UserProfile) => ProfileApi.upsertMatching({ ...patch, ...matchingCondition(owner) });
    const explain = (message: string): never => {
      showToast(message, 'error');
      throw new ExplainedSaveError(message);
    };
    let expected = checkOwner();
    if (!base.matchingStatus && expected.matchingStatus) {
      setReviewCreation(true);
      explain('A matching profile was created elsewhere. Review it before saving.');
    }
    let res: Awaited<ReturnType<typeof write>>;
    try {
      res = await write(base);
    } catch (err) {
      if (errorCode(err) === 'MATCHING_ERASING') explain(MATCHING_COPY.erasingConflict);
      if (errorCode(err) !== 'CONFLICT') throw err;
      checkOwner(expected);
      const fresh = await ProfileApi.getMine().then(toUserProfile).catch(error => {
        if (!isNotFound(error)) throw error;
        // A draft can be the only item before signup. Discard all of its fields on expiry.
        return toUserProfile({ chat: { userId: user.id } });
      });
      checkOwner(expected);
      if (fresh.id !== user.id) throw err;
      // Retry once only when every field the member edited is unchanged on the same draft.
      const changed = Object.keys(patch).some(key => {
        const field = key as keyof UserProfile;
        return JSON.stringify(base[field]) !== JSON.stringify(fresh[field]);
      });
      if (possibleIdentityRepair(base, fresh)) {
        // Keep the original form and token. Rebinding them here could write to a replacement draft.
        explain('Your profile changed. Copy any unsaved edits, then refresh before saving again.');
      }
      if (!sameDraft(base, fresh) || changed || !fresh.editToken) {
        if (!base.matchingStatus && fresh.matchingStatus) {
          setReviewCreation(true);
          setCurrentUser(fresh);
          explain('A matching profile was created elsewhere. Review it before saving.');
        }
        if (!sameDraft(base, fresh)) {
          previousUser.current = undefined;
          setBuilding(false);
        }
        setCurrentUser(fresh);
        explain(sameDraft(base, fresh)
          ? 'This field changed elsewhere. Review the refreshed profile before saving.'
          : 'Your previous matching profile was removed. Its edits were discarded.');
      }
      expected = fresh;
      setCurrentUser(fresh);
      try {
        res = await write(fresh);
      } catch (retryError) {
        if (errorCode(retryError) === 'MATCHING_ERASING') explain(MATCHING_COPY.erasingConflict);
        if (errorCode(retryError) === 'CONFLICT') explain('Your profile changed again. Refresh it before saving.');
        throw retryError;
      }
    }
    // Commit the receipt and its fields in one store update, at the caller's commit point.
    return () => {
      const saved = {
        ...checkOwner(expected),
        editToken: res.editToken,
        matchingStatus: res.status,
        lastEditedAt: res.lastEditedAt,
        draftExpiresAt: res.draftExpiresAt,
      };
      acceptLocalCreation(saved);
      // A media write can itself issue an ID. Its checked receipt proves the
      // transition for this editor, unlike an unsolicited owner refresh. Never
      // advance the detail precondition past an intervening remote revision.
      if (saved.editToken && expected.editToken && previousUser.current?.id === saved.id
        && previousUser.current.editToken === expected.editToken) {
        previousUser.current = { ...previousUser.current, editToken: saved.editToken };
        if (detailBase.current.editToken === expected.editToken) {
          detailBase.current = { ...detailBase.current, editToken: saved.editToken, matchingStatus: saved.matchingStatus };
        }
      }
      return saved;
    };
  };

  const turnOnMatching = async () => {
    setEnableMessage(null);
    const result = await matchingMode.enable(user.editToken);
    if (result.ok) {
      showToast('Matching is on. Discover is ready for you.', 'success');
    } else {
      setEnableMessage(result.message);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || photoBusy || (!replaceRejected && photos.length >= 6)) return;
    if (!file.size || (!file.type.startsWith('image/') && !isHeicFile(file))) {
      e.target.value = '';
      showToast('Choose an image for your profile photo.', 'error');
      return;
    }
    setUploadingPhoto(true);
    try {
      const updated = await uploadGalleryPhoto(user, file, confirm, checkOwner);
      if (!updated) return;
      checkOwner();
      acceptLocalCreation(updated);
      setCurrentUser(updated);
      void onSaved?.();
      showToast('Photo uploaded — screening for safety…', 'success');
    } catch (err) {
      showToast(errorCode(err) === 'MATCHING_ERASING' ? MATCHING_COPY.erasingConflict : errorMessage(err, 'Failed to upload photo.'), 'error');
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemovePhoto = async (index: number) => {
    const removed = photos[index];
    if (!removed || photoBusy || !canDeletePhoto(user, removed)) return;
    const pictures = photos.filter(key => key !== removed);
    setChangingPicture(removed);
    try {
      const pictureTransforms = { ...user.pictureTransforms };
      delete pictureTransforms[removed];
      const receipt = await saveMatching({ pictures, pictureTransforms });
      const latest = receipt();
      const fieldModerationStatus = { ...latest.fieldModerationStatus };
      delete fieldModerationStatus[removed];
      setCurrentUser({ ...latest, pictures, photos: pictures, pictureTransforms, fieldModerationStatus });
      void onSaved?.();
      showToast('Photo removed.', 'success');
    } catch (err) {
      if (err instanceof ExplainedSaveError) return;
      showToast('Could not remove photo.', 'error');
    } finally {
      setChangingPicture(null);
    }
  };

  const handleAudioBlobUpload = async (file: Blob) => {
    if (!file.size || !file.type.startsWith('audio/')) {
      showToast('Please record a voice prompt before saving.', 'error');
      return;
    }
    setUploadingAudio(true);
    try {
      const key = await ProfileApi.uploadMedia(file, 'MATCHING');

      const receipt = await saveMatching({ audioPrompt: key });
      const latest = receipt();
      setAudioPromptKey(key);
      setAudioPreviewUrl(URL.createObjectURL(file));
      setPlaybackProgress(0);
      setAudioDuration(0);
      // New media triggers asynchronous moderation server-side. Reflect that honestly rather than
      // showing an approved (or stale) badge: mark the new key PENDING and escalate the overall
      // status. The real per-field verdict replaces this on the next profile fetch.
      const nextFieldStatus = {
        ...retainedPhotoVerdicts(latest),
        [key]: 'PENDING',
        audioPrompt: 'PENDING',
      };
      setCurrentUser({
        ...latest,
        audioPrompt: key,
        fieldModerationStatus: nextFieldStatus,
        moderationStatus: 'PENDING_MEDIA',
      });
      showToast('Voice note uploaded — screening for safety…', 'success');
    } catch (err: any) {
      if (err instanceof ExplainedSaveError) return;
      console.error('Audio upload error:', err);
      showToast(errorCode(err) === 'MATCHING_ERASING' ? MATCHING_COPY.erasingConflict : errorMessage(err, 'Failed to upload voice note.'), 'error');
    } finally {
      setUploadingAudio(false);
      setShowAudioRecorder(false);
    }
  };

  const handleRemoveAudio = async () => {
    const oldKey = audioPromptKey || user.audioPrompt;
    setUploadingAudio(true);
    setIsPlayingAudio(false);
    try {
      // Send an explicit empty string (NOT undefined). The profile update is a null-coalescing
      // merge server-side: an omitted/undefined field means "keep existing", so `undefined` here
      // would silently NOT delete the voice note. A blank string is the backend's "clear" signal —
      // it drops the audioPrompt attribute and deletes the S3 object as an orphan.
      const receipt = await saveMatching({ audioPrompt: '' });
      const latest = receipt();
      setAudioPromptKey('');
      setAudioPreviewUrl('');
      setPlaybackProgress(0);
      setAudioDuration(0);
      const nextFieldStatus = { ...(latest.fieldModerationStatus || {}) };
      delete nextFieldStatus.audioPrompt;
      if (oldKey) delete nextFieldStatus[oldKey];
      setCurrentUser({
        ...latest,
        audioPrompt: undefined,
        fieldModerationStatus: nextFieldStatus,
      });
      showToast('Voice note removed.', 'success');
    } catch (err) {
      if (err instanceof ExplainedSaveError) return;
      showToast('Could not remove voice note.', 'error');
    } finally {
      setUploadingAudio(false);
    }
  };

  
  const handleAudioTimeUpdate = () => {
    if (audioRef.current) {
      setPlaybackProgress(audioRef.current.currentTime);
    }
  };

  const handleAudioLoadedMetadata = () => {
    if (audioRef.current) {
      setAudioDuration(audioRef.current.duration);
    }
  };

  const formatSavedTime = (seconds: number) => {
    if (!seconds || isNaN(seconds) || seconds === Infinity) return '00:00';
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const togglePlayAudio = () => {
    if (!audioRef.current) return;
    if (isPlayingAudio) {
      audioRef.current.pause();
      setIsPlayingAudio(false);
    } else {
      const audio = audioRef.current;
      void audio.play().then(() => {
        if (audioRef.current === audio && !audio.paused) setIsPlayingAudio(true);
      }).catch(error => {
        if (audioRef.current !== audio || error?.name === 'AbortError') return;
        setIsPlayingAudio(false);
        if (error?.name === 'NotSupportedError') voice.onError();
      });
    }
  };

  const setPrimaryPhoto = async (key: string) => {
    if (photoBusy || erasing) return;
    setChangingPicture(key);
    try {
      const result = await promotePhoto(user, key, confirm, checkOwner, extraPhoto);
      if (!result) return;
      checkOwner();
      if (result.user.id !== user.id) return;
      setCurrentUser(result.user);
      showToast('Profile picture changed. Check its review status here.', 'success');
      void onSaved?.();
    } catch (err) {
      showToast(pictureError(err), 'error');
      void onSaved?.();
    } finally {
      setChangingPicture(null);
    }
  };

  const reorderPhotos = async (from: number, to: number) => {
    setDrag(null);
    if (photoBusy || erasing || !photos[from] || !photos[to] || from === to) return;
    if (user.avatarKey && (from === 0 || to === 0)) {
      const candidate = photos[Math.max(from, to)];
      if (canUsePhoto(user, candidate)) await setPrimaryPhoto(candidate);
      else showToast('Only an approved photo can become your main photo.', 'error');
      return;
    }
    const pictures = [...photos];
    pictures.splice(to, 0, pictures.splice(from, 1)[0]);
    await savePhotoOrder(pictures, photos[from]);
  };

  const refreshOrder = async (saved: UserProfile) => {
    setUnconfirmedOrder(saved);
    try {
      // The normal owner hook rejects responses overtaken by other edits. A refresh
      // failure leaves the receipt intact and retrying only reads the saved profile.
      if (onSaved) await onSaved();
      else {
        const fresh = toUserProfile(await ProfileApi.getMine());
        if (useAppStore.getState().currentUser === saved && fresh.id === saved.id
          && fresh.editToken === saved.editToken) setCurrentUser(fresh);
      }
    } catch {
      // Keep the retry available. Do not send the mutation a second time.
    } finally {
      if (useAppStore.getState().currentUser !== saved) setUnconfirmedOrder(undefined);
    }
  };

  const savePhotoOrder = async (pictures: string[], busyKey: string) => {
    const problem = orderProblem(user, pictures);
    if (problem) return showToast(problem, 'error');
    setChangingPicture(createsAvatar ? pictures[0] : busyKey);
    try {
      if (createsAvatar && !await confirm('first')) return;
      let receipt: Awaited<ReturnType<typeof saveMatching>> | undefined;
      await saveWithFaceCheck(async keep => {
        receipt = await saveMatching({ pictures, ...(keep ? { keepUnverified: true } : {}) });
      }, confirm);
      if (!receipt) return;
      const updated = withSavedGallery(receipt(), pictures);
      setCurrentUser(updated);
      if (updated.editToken && (galleryNeedsRepair(user) || createsAvatar)) await refreshOrder(updated);
      else void onSaved?.();
    } catch (err) {
      if (err instanceof ExplainedSaveError) return;
      showToast('Could not reorder photos. Please try again.', 'error');
    } finally {
      setChangingPicture(null);
    }
  };

  const dropTarget = (x: number, y: number) => {
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-photo-slot]');
    return tile && photosSection.current?.contains(tile) ? Number(tile.dataset.photoSlot) : -1;
  };

  const finalInterests = selectedInterests.map(
    (i) => INTEREST_ENUM_MAP[i] || i.toUpperCase().replace(/[\s&-]+/g, '_')
  );
  const finalLanguages = selectedLanguages.map((l) => l.toUpperCase().replace(/[\s&-]+/g, '_'));

  // The footer reflects the same normalized patch that will actually be sent.
  const baseInterests = [...new Set(base.interests ?? [])];
  const height = numberOrUndefined(basic.height);
  const invalidHeight = Boolean(basic.height.trim() && height === undefined);
  const trimmedBio = basic.bio.trim();
  const trimmedWork = basic.work.trim();
  const trimmedEducation = basic.education.trim();
  const trimmedHometown = basic.hometown.trim();
  const trimmedLocation = basic.currentLocation.trim();

  // Sent only when it changed (omitted keeps what is stored); it replaces the stored value whole,
  // and `{}` clears it.
  const birthTimePlaceEdit = birthTimePlaceUpdate(birthTimePlace, base.birthTimePlace);
  const profilePayload: Parameters<typeof ProfileApi.upsertMatching>[0] = { ...birthTimePlaceEdit };
  // Compare against the original editor snapshot, even after a background profile refresh.
  // Gallery and voice changes already have their own writes.
  const textValues = {
    bio: trimmedBio,
    work: trimmedWork,
    education: trimmedEducation,
    hometown: trimmedHometown,
    currentLocation: trimmedLocation,
  };
  for (const [field, value] of Object.entries(textValues)) {
    const key = field as keyof typeof textValues;
    if (value !== (base[key] ?? '').trim()) profilePayload[key] = value;
  }
  if (gender && gender !== base.gender) profilePayload.gender = gender;
  if (height !== base.height) profilePayload.height = height ?? 0;
  const selectors = {
    relationshipType: optional.relationshipType,
    wantsKids: optional.wantsKids,
    familyPlans: optional.familyPlans,
    smokingStatus: optional.smoking,
    drinkingStatus: optional.drinking,
    religion: optional.religion,
    starSign: optional.starSign,
  };
  for (const [field, value] of Object.entries(selectors)) {
    const key = field as keyof typeof selectors;
    if (value !== (base[key] ?? '')) profilePayload[key] = value;
  }
  if (JSON.stringify(interestedInGenders) !== JSON.stringify(base.interestedIn ?? [])) {
    Object.assign(
      profilePayload,
      interestedInGenders.length ? matchingSetupFields(interestedInGenders) : { interestedIn: [] }
    );
  }
  const lists = { interests: finalInterests, languages: finalLanguages };
  for (const [field, value] of Object.entries(lists)) {
    const key = field as keyof typeof lists;
    const initial = key === 'interests' ? baseInterests : base[key] ?? [];
    if (JSON.stringify(value) !== JSON.stringify(initial)) profilePayload[key] = value;
  }
  if (JSON.stringify(promptsToSave) !== JSON.stringify(base.prompts ?? [])) profilePayload.prompts = promptsToSave;

  // A member who opens the builder can explicitly create the first draft even if
  // it is blank. Saving chat details alone must never create a matching profile.
  const creatingDraft = showEditor && !user.matchingStatus && !chat.dirty;
  const resolving = resolvingCities > 0 || resolvingBirthplace;
  const matchingPending = showEditor && (creatingDraft || reviewCreation || unavailablePrompt ||
    resolving || invalidHeight || (hasEdits && Object.keys(profilePayload).length > 0));
  const pending = chat.dirty || matchingPending;
  const autoSaving = uploadingAudio ? 'Saving voice prompt…'
    : chatBusy || uploadingPhoto || changingPicture ? 'Saving photo changes…' : null;
  const blocked = photoBusy || matchingMode.busy ||
    (matchingPending && (reviewCreation || unavailablePrompt || resolving || showAudioRecorder));

  const saveMatchingDetails = async () => {
    // The caller validates both sections before starting either write.
    const receipt = await saveMatching(profilePayload, base);
    const latest = receipt();
    const updated: UserProfile = { ...latest };
    for (const [key, value] of Object.entries(profilePayload)) {
      const clear = value === '' || (key === 'height' && value === 0)
        || (key === 'birthTimePlace' && Object.keys(value).length === 0);
      Object.assign(updated, { [key]: clear ? undefined : value });
    }
    // Apply only the changed fields to the latest snapshot, including after a conflict retry.
    const nextFieldStatus = retainedPhotoVerdicts(latest);
    let anyTextChanged = false;
    for (const key of Object.keys(textValues)) {
      if (!(key in profilePayload)) continue;
      if (textValues[key as keyof typeof textValues]) nextFieldStatus[key] = 'PENDING';
      else delete nextFieldStatus[key];
      anyTextChanged = true;
    }
    if (profilePayload.prompts) {
      profilePayload.prompts.forEach((p, idx) => {
        nextFieldStatus['prompt:' + p.promptId] = 'PENDING';
        nextFieldStatus['prompt:' + idx] = 'PENDING';
      });
      anyTextChanged = true;
    }
    if (anyTextChanged) {
      updated.fieldModerationStatus = nextFieldStatus;
      updated.moderationStatus = !latest.moderationStatus || latest.moderationStatus === 'APPROVED'
        ? 'PENDING_TEXT' : 'PENDING_REVIEW';
    }
    detailBase.current = updated;
    previousUser.current = undefined;
    setCurrentUser(updated);
    setPromptsList(promptsToSave);
    setSelectedPrompt(undefined);
    setNewPromptAnswer('');
  };

  const saveChanges = async () => {
    if (!pending || blocked) return;
    if (chat.dirty && chat.error) {
      showToast(chat.error, 'error');
      const input = document.getElementById(chat.name ? 'dob' : 'chat-display-name');
      const details = input?.closest('details');
      if (details) details.open = true;
      input?.focus();
      return;
    }
    if (matchingPending) {
      if (promptsToSave.some(prompt => !prompt.answer?.trim())) {
        showToast('Answer the prompt or remove it before saving.', 'error');
        return;
      }
      if (finalInterests.length > interestLimit && JSON.stringify(finalInterests) !== JSON.stringify(baseInterests)) {
        showToast(`Choose up to ${interestLimit} interests before saving your changes.`, 'error');
        return;
      }
      if (invalidHeight) {
        showToast('Enter a whole height between 50 and 275 cm or leave it blank.', 'error');
        return;
      }
    }

    // These endpoints are independent. Commit each successful receipt before
    // starting the next write so retrying never repeats a successful change.
    let matchingSaved = false;
    try {
      if (matchingPending) {
        setSaving('matching');
        await saveMatchingDetails();
        matchingSaved = true;
      }
      if (chat.dirty) {
        setSaving('chat');
        await saveChatDetails(user, chat);
        setChatDraft(undefined);
      }
      // Chat returns a status only. Wait for the refresh to pick up its next edit token.
      try {
        await onSaved?.();
      } catch {
        showToast('Changes saved. Refresh to see the latest profile.', 'info');
        return;
      }
      if (useAppStore.getState().currentUser?.id === user.id) showToast('Profile updated successfully!', 'success');
    } catch (err) {
      if (err instanceof ExplainedSaveError || useAppStore.getState().currentUser?.id !== user.id) return;
      if (matchingSaved) {
        showToast('Matching profile saved. Your chat changes are still unsaved. Please try again.', 'error');
        return;
      }
      const message = errorMessage(err, '');
      const specific = message.startsWith('birthTimePlace.') || (!matchingPending && Boolean(message));
      showToast(specific ? message : 'Profile save failed — please try again.', 'error');
    } finally {
      setSaving(null);
    }
  };

  const previewPhotos = photos.filter((key) => !rejectedPicture(
    key === user.avatarKey ? avatarVerdict(user) : fieldStatus[key]
  ));
  const previewProfileData: DiscoveryProfileData = {
    id: user.id,
    name: chat.name || user.displayName || user.name || 'Anonymous',
    displayName: chat.name || user.displayName || user.name || 'Anonymous',
    age: displayAge,
    bio: basic.bio.trim(),
    work: basic.work.trim(),
    education: basic.education.trim(),
    height: numberOrUndefined(basic.height),
    hometown: basic.hometown,
    currentLocation: basic.currentLocation,
    verified: Boolean(user.verified),
    photos: previewPhotos,
    pictures: previewPhotos,
    videos: user.videos,
    educationLevel: user.educationLevel,
    politicalView: user.politicalView,
    drugsStatus: user.drugsStatus,
    familyPlans: optional.familyPlans,
    interestedIn: interestedInGenders,
    pictureTransforms: user.pictureTransforms,
    audioPrompt: audioPromptKey || undefined,
    prompts: promptsToSave,
    gender,
    interests: finalInterests,
    languages: finalLanguages,
    causes: user.causes,
    communities: user.communities,
    qualities: user.qualities,
    exercise: user.exercise,
    cannabisStatus: user.cannabisStatus,
    relationshipType: optional.relationshipType,
    wantsKids: optional.wantsKids,
    smokingStatus: optional.smoking,
    drinkingStatus: optional.drinking,
    religion: optional.religion,
    starSign: optional.starSign,
  };

  const savingLabel = saving === 'chat' ? 'Saving chat profile…' : 'Saving matching profile…';
  const sectionLabel = chat.dirty && matchingPending ? 'Chat and matching profiles'
    : chat.dirty ? 'Chat profile' : 'Matching profile';
  const saveBar = (pending || savingProfile || autoSaving) && (
    <div className="profile-save shrink-0 border-t border-border bg-bg px-1 py-2">
      {pending || savingProfile ? (
        <button type="button" onClick={() => void saveChanges()} disabled={blocked}
          aria-busy={savingProfile || Boolean(autoSaving)}
          aria-labelledby="profile-save-label"
          aria-describedby={savingProfile ? undefined : 'profile-save-details'}
          {...trackProps(UiElement.PROFILE_EDIT_SAVE)}
          className="flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-accent px-2 py-2 text-sm font-semibold text-bg transition-opacity enabled:hover:opacity-90 disabled:opacity-50 disabled:aria-busy:opacity-100">
          {(savingProfile || autoSaving) && <LoadingSpinner size="sm" surface="inverse" />}
          <span className="flex min-w-0 flex-col items-center gap-0.5">
            <span id="profile-save-label">{savingProfile ? savingLabel : 'Save Changes'}</span>
            {!savingProfile && (
              <span id="profile-save-details" role="status"
                className="text-[11px] leading-4 font-normal text-bg/80 min-[360px]:text-xs">
                {autoSaving ?? <>
                  <span>{creatingDraft ? 'New draft' : 'Unsaved changes'}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{sectionLabel}</span>
                </>}
              </span>
            )}
          </span>
        </button>
      ) : (
        <div role="status" className="flex min-h-6 items-center justify-center gap-2 text-sm font-medium">
          <LoadingSpinner size="sm" /> {autoSaving}
        </div>
      )}
    </div>
  );

  return (
    <ProfileWorkspace preview={showEditor ? previewProfileData : undefined}
      saving={savingProfile} footer={saveBar}>
      {dialog}
      <ChatProfileCard user={user} onSaved={onSaved} busy={photoBusy} onBusy={setChatBusy}
        edits={chatEdits}
        onEdit={change => setChatDraft(prev => ({
          id: user.id, edits: { ...(prev?.id === user.id ? prev.edits : {}), ...change },
        }))}
        onChoosePhoto={showEditor && hasApproved ? () => {
          photosSection.current?.scrollIntoView?.({ block: 'start' });
          photosSection.current?.querySelector<HTMLButtonElement>('[data-primary-photo]')?.focus({ preventScroll: true });
        } : undefined} />

      {(discoveryEligible || hasMatchingProfile) && (
        <div ref={matchingSectionRef} className="mt-5 scroll-mt-4 empty:hidden">
          <MatchingStatusCard
            matchingStatus={userState?.matching.status}
            hasMatchingProfile={hasMatchingProfile}
            draftExpiresAt={user.matchingStatus === 'DRAFT' ? user.draftExpiresAt : undefined}
            discoveryEligible={discoveryEligible}
            building={building}
            busy={matchingMode.busy}
            gaps={matchingMode.gaps}
            message={enableMessage}
            onBuild={showMatchingBuilder}
            onTurnOn={() => void turnOnMatching()}
            onOpenSettings={onOpenSettings}
          />
        </div>
      )}

      {showEditor && (
      <>
      {ownPhotoLightbox}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handlePhotoUpload}
        accept="image/*"
        className="hidden"
      />

      <div className="profile-matching mt-6 space-y-5 text-text">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-bold tracking-tight">Matching profile</h2>
            <ModerationBadge status={effectiveModerationStatus} rejectionLabel="Needs changes" showLabel />
          </div>
          <nav className="profile-shortcuts" aria-label="Edit matching profile">
            {[
              { label: 'Bio', value: basic.bio.trim() ? 'Edit bio' : 'Add a bio', icon: User, ref: bioField },
              { label: 'Voice', value: audioPromptKey ? 'Recorded' : 'Record', icon: AudioLines, ref: voiceSection },
              { label: 'Prompts', value: promptsToSave.length ? `${promptsToSave.length} of ${MAX_PROMPTS} answered` : 'Add an answer', icon: MessageSquareText, ref: promptsSection },
              { label: 'Interests', value: selectedInterests.length ? `${selectedInterests.length} selected` : 'Choose interests', icon: Sparkles, ref: interestsSection },
            ].map(({ label, value, icon: Icon, ref }) => (
              <button key={label} type="button" {...trackProps(UiElement.PROFILE_EDIT_OPEN)}
                onClick={() => {
                  ref.current?.focus({ preventScroll: true });
                  ref.current?.scrollIntoView?.({ block: 'start' });
                }}>
                <Icon className="size-5" aria-hidden />
                <span className="font-semibold text-sm">{label}</span>
                <span className="text-xs text-text-secondary">{value}</span>
              </button>
            ))}
          </nav>
        </div>

        {/* Photos Card */}
        <section ref={photosSection} className="scroll-mt-4 bg-surface-card border border-border rounded-2xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-text flex items-center gap-2">
                <ImageIcon className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" />
                Photos ({photos.length}/6)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={photoBusy || (!replaceRejected && photos.length >= 6)}
              {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
              aria-busy={uploadingPhoto}
              className="py-2 px-3.5 bg-accent text-bg text-xs font-semibold rounded-xl hover:opacity-90 transition-opacity flex items-center gap-1.5 disabled:opacity-40 disabled:aria-busy:opacity-100 cursor-pointer shrink-0 whitespace-nowrap"
            >
              {uploadingPhoto ? <LoadingSpinner size="sm" surface="inverse" /> : <Plus className={ICON_SECTION.section.actionIcon} />} {replaceRejected ? 'Replace rejected' : 'Add photo'}
            </button>
          </div>

          {pendingOrder && <p role="status" className="text-sm text-text-secondary">
            Photo order saved. Waiting to confirm the photos and crops.
            <button type="button" disabled={!!changingPicture}
              {...trackProps(UiElement.PROFILE_EDIT_PHOTO_REORDER)}
              onClick={() => void refreshOrder(user)} className="ml-2 font-semibold text-accent">
              Refresh photos
            </button>
          </p>}
          {user.matchingStatus && galleryNeedsRepair(user) && (
            <div className="text-sm text-text-secondary">
              {repairProblem ?? <>
                Save the displayed photo order to put your main photo first and remove duplicate entries before switching photos.
                <button type="button" disabled={photoBusy || erasing}
                  {...trackProps(UiElement.PROFILE_EDIT_PHOTO_REORDER)}
                  onClick={() => void savePhotoOrder(photos, photos[0])}
                  className="ml-2 font-semibold text-accent disabled:opacity-40">
                  {createsAvatar ? 'Review main photo and order' : 'Save photo order'}
                </button>
              </>}
            </div>
          )}
          {user.matchingStatus === 'ACTIVE' && approvedPhotos(user).length < minimumPhotos && (
            <p role="status" className="text-sm text-text-secondary">
              Your profile needs three approved photos to appear in Discover.
            </p>
          )}
          <p className="text-sm text-text-secondary">
            {photos.length > 1 ? 'Drag photos to reorder them. Pick an approved photo as your main one.' : 'Start with a clear portrait, then add moments that feel like you.'}
          </p>
          <div className="profile-photos grid gap-3">
            {photos.map((photo, index) => (
              <div
                key={photo}
                data-photo-slot={index}
                draggable={photos.length > 1 && !photoBusy}
                onDragStart={event => {
                  if (photoBusy) { event.preventDefault(); return; }
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', String(index));
                  setDrag({ from: index, to: index });
                }}
                onDragOver={event => {
                  if (!drag) return;
                  event.preventDefault();
                  if (drag.to !== index) setDrag({ from: drag.from, to: index });
                }}
                onDrop={event => {
                  if (!drag) return;
                  event.preventDefault();
                  void reorderPhotos(drag.from, index);
                }}
                onDragEnd={() => setDrag(null)}
                className={'min-w-0 overflow-hidden rounded-xl bg-surface border border-border ' +
                  (drag?.from === index ? 'opacity-50' : drag?.to === index ? 'ring-2 ring-accent' : '')}
              >
                <div className="relative aspect-square overflow-hidden">
                  <button type="button" onClick={() => openOwnPhoto(index)}
                    aria-label={`View photo ${index + 1} full screen`}
                    {...trackProps(UiElement.PROFILE_PHOTO_OPEN, { index })}
                    className="block w-full h-full overflow-hidden cursor-zoom-in">
                    <span className="flex items-center w-full h-full">
                      <ProfilePhoto src={photo} transform={user.pictureTransforms?.[photo]} alt={'Photo ' + (index + 1)} />
                    </span>
                  </button>
                  <PhotoStatsBadge stats={photoStats[photo]} />
                  {photos.length > 1 && (
                    <button type="button" aria-label={`Move photo ${index + 1}`} title="Drag to reorder or use the arrow keys"
                      disabled={photoBusy}
                      {...trackProps(UiElement.PROFILE_EDIT_PHOTO_REORDER)}
                      draggable={false} className="absolute top-1 left-1 size-10 rounded-xl bg-black/65 text-white flex items-center justify-center cursor-grab active:cursor-grabbing touch-none"
                      onPointerDown={event => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        event.currentTarget.setPointerCapture(event.pointerId);
                        setDrag({ from: index, to: index });
                      }}
                      onPointerMove={event => {
                        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                        setDrag({ from: index, to: dropTarget(event.clientX, event.clientY) });
                      }}
                      onPointerUp={event => {
                        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                          void reorderPhotos(index, dropTarget(event.clientX, event.clientY));
                        }
                      }}
                      onPointerCancel={() => setDrag(null)}
                      onLostPointerCapture={() => setDrag(null)}
                      onKeyDown={event => {
                        const offset = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1
                          : ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : 0;
                        if (!offset) return;
                        event.preventDefault();
                        void reorderPhotos(index, index + offset);
                      }}>
                      <GripVertical className="size-5" />
                    </button>
                  )}
                  {canDeletePhoto(user, photo) && (
                    <button type="button" onClick={() => void handleRemovePhoto(index)}
                      disabled={photoBusy} aria-label={`Remove photo ${index + 1}`}
                      {...trackProps(UiElement.PROFILE_EDIT_PHOTO_REMOVE)}
                      className="absolute top-1 right-1 p-3 rounded-xl bg-black/70 hover:bg-red-600 text-white cursor-pointer">
                      <Trash2 className={ICON_SECTION.section.rowIcon} />
                    </button>
                  )}
                </div>
                <div className="min-h-11 flex flex-col items-center justify-center text-xs">
                  {canUsePhoto(user, photo) ? (
                    <button type="button" data-primary-photo onClick={() => void setPrimaryPhoto(photo)}
                      disabled={photoBusy} aria-label={`Set photo ${index + 1} as profile picture`}
                      {...trackProps(UiElement.PROFILE_EDIT_PHOTO_SET_PRIMARY)}
                      className="min-h-11 w-full px-1 flex flex-col items-center justify-center bg-surface-hover text-accent font-semibold disabled:opacity-50 cursor-pointer">
                      {changingPicture === photo ? 'Updating…' : 'Set as main'}
                      <span className="text-[10px] text-emerald-500">Approved</span>
                    </button>
                  ) : (
                    <>
                      {photo === user.avatarKey && <span className="font-semibold text-accent">Main photo</span>}
                      {(photo === user.avatarKey || !rejectedPicture(fieldStatus[photo])) && (
                        <ModerationBadge status={photo === user.avatarKey ? avatarVerdict(user) : fieldStatus[photo]}
                          rejectionLabel="Not approved" showLabel />
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
            {Array.from({ length: Math.max(0, 6 - photos.length) }, (_, i) => {
              return (
                <button key={'empty-' + i} type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={photoBusy}
                  aria-label={'Add photo, slot ' + (photos.length + i + 1)}
                  {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
                  className="profile-add-photo flex flex-col items-center justify-center min-w-0 rounded-xl border border-dashed disabled:opacity-40 cursor-pointer">
                  <Plus className="size-8 rounded-full p-1.5" aria-hidden />
                  <span className="font-semibold text-xs px-1">
                    {['A portrait', 'A favourite place', 'A hobby', 'A day out', 'A candid moment', 'A little surprise'][photos.length + i]}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <div className="profile-stories grid gap-5 items-start">
          <section ref={voiceSection} tabIndex={-1} className="min-w-0 bg-surface-card border border-border rounded-2xl p-4 sm:p-5 space-y-4">
            <h3 className="text-sm font-bold text-text flex items-center gap-2">
              <span className="rounded-full p-2 bg-accent/10 text-accent"><AudioLines className="size-4" aria-hidden /></span>
              Voice prompt
            </h3>
            {!audioPromptKey && !showAudioRecorder && !uploadingAudio && (
              <>
                <div aria-hidden className="profile-wave">
                  {[8,14,10,19,35,21,12,25,43,49,31,18,8,15,22,13,28,36,16,10,17,31,44,28,39,23,15,11,25,17,9,14,8].map((height, i) =>
                    <span key={i} style={{ height }} />)}
                </div>
                <p className="text-sm text-text-secondary">Tell a story or share a favourite memory in 30 seconds.</p>
                <button
                  type="button"
                  disabled={photoBusy}
                  onClick={() => setShowAudioRecorder(true)}
                  {...trackProps(UiElement.PROFILE_EDIT_VOICE_ADD)}
                  className="w-full min-h-11 px-3.5 rounded-xl bg-accent text-bg text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer hover:opacity-90"
                >
                  <Mic className={ICON_SECTION.section.actionIcon} aria-hidden /> Record voice prompt
                </button>
              </>
            )}

            {showAudioRecorder && !uploadingAudio && (
              <AudioRecorder
                onSave={handleAudioBlobUpload}
                onCancel={() => setShowAudioRecorder(false)}
              />
            )}

            {uploadingAudio && (
              <div className="flex items-center gap-2 text-xs font-medium text-text-muted p-4 rounded-xl bg-surface border border-border">
                <LoadingSpinner /> Saving voice prompt…
              </div>
            )}

            {audioPromptKey && !uploadingAudio && !showAudioRecorder && (
              <div className="p-3.5 rounded-xl border border-border bg-surface flex flex-wrap items-center justify-between gap-3 sm:gap-4">
                <div className="flex items-center gap-3 sm:gap-4 flex-1 min-w-0">
                  <button
                    type="button"
                    aria-label={isPlayingAudio ? "Pause voice prompt" : "Play voice prompt"}
                    disabled={!voice.src || voice.failed}
                    onClick={togglePlayAudio}
                    {...trackProps(UiElement.PROFILE_VOICE_PLAY, { value: isPlayingAudio ? 'pause' : 'play' })}
                    className="w-10 h-10 rounded-full bg-accent text-bg flex items-center justify-center shadow hover:bg-accent/90 shrink-0 cursor-pointer"
                  >
                    {isPlayingAudio ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-1" />}
                  </button>
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-accent flex items-center gap-1.5">
                        <Volume2 className="w-3.5 h-3.5" /> {voice.failed ? "Voice note unavailable" : "Voice Note"}
                        <ModerationBadge
                          status={
                            uploadingAudio
                              ? 'PENDING'
                              : (audioPromptKey ? fieldStatus[audioPromptKey] : undefined) ||
                                fieldStatus.audioPrompt ||
                                (user.audioPrompt ? fieldStatus[user.audioPrompt] : undefined) ||
                                (effectiveModerationStatus === 'APPROVED' ? 'APPROVED' : undefined)
                          }
                          showLabel
                        />
                      </span>
                      <span className="text-[11px] font-mono text-text-muted">
                        {formatSavedTime(playbackProgress)} / {formatSavedTime(audioDuration)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-border rounded-full overflow-hidden">
                      <div
                        className="h-full bg-accent transition-all duration-100 ease-linear"
                        style={{ width: `${audioDuration > 0 ? (playbackProgress / audioDuration) * 100 : 0}%` }}
                      />
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={photoBusy}
                  onClick={handleRemoveAudio}
                  {...trackProps(UiElement.PROFILE_EDIT_VOICE_REMOVE)}
                  className="text-text-muted hover:text-red-600 p-2 rounded-lg hover:bg-surface-hover shrink-0 cursor-pointer"
                  title="Remove Voice Note"
                >
                  <Trash2 className={ICON_SECTION.section.rowIcon} />
                </button>
                <audio
                  ref={audioRef}
                  src={voice.src}
                  onError={voice.onError}
                  onTimeUpdate={handleAudioTimeUpdate}
                  onLoadedMetadata={handleAudioLoadedMetadata}
                  onEnded={() => { setIsPlayingAudio(false); setPlaybackProgress(0); }}
                  className="hidden"
                />
              </div>
            )}
            {audioPromptKey && !uploadingAudio && !showAudioRecorder && (
              <button
                type="button"
                disabled={photoBusy}
                onClick={() => { setIsPlayingAudio(false); setShowAudioRecorder(true); }}
                {...trackProps(UiElement.PROFILE_EDIT_VOICE_ADD)}
                className="w-full min-h-11 flex items-center justify-center gap-2 rounded-xl bg-surface border border-border text-sm font-semibold hover:bg-surface-hover"
              >
                <Mic className="size-4" aria-hidden /> Record again
              </button>
            )}
          </section>

          <section ref={promptsSection} tabIndex={-1} className="min-w-0 bg-surface-card border border-border rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-text flex items-center gap-2">
                <span className="rounded-full p-2 bg-accent/10 text-accent"><MessageSquareText className="size-4" aria-hidden /></span>
                Written Prompts
              </h3>
              <span className="text-xs text-text-secondary tabular-nums">{promptsList.length} of {MAX_PROMPTS}</span>
            </div>
            {promptsList.length > 0 && (
              <div className="space-y-2.5">
                {promptsList.map((p, index) => (
                  <div
                    key={p.promptId}
                    className="p-3 rounded-xl border border-border bg-surface flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-bold text-accent">
                          {promptTitle(p.promptId)}
                        </span>
                        <ModerationBadge
                          status={fieldStatus['prompt:' + p.promptId] || fieldStatus['prompt:' + index]}
                          showLabel
                        />
                      </div>
                      <textarea
                        aria-label={`Edit answer to ${promptTitle(p.promptId)}`}
                        className="field-input rounded-lg resize-y"
                        maxLength={ANSWER_LIMIT}
                        rows={3}
                        value={p.answer}
                        disabled={savingProfile}
                        onChange={e => {
                          const answer = e.target.value;
                          setPromptsList(list => list.map(item => item.promptId === p.promptId ? { ...item, answer } : item));
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={savingProfile}
                      onClick={() => removePrompt(p.promptId)}
                      {...trackProps(UiElement.PROFILE_EDIT_PROMPT_REMOVE)}
                      className="text-text-muted hover:text-red-600 size-11 grid place-items-center shrink-0 rounded-lg hover:bg-surface-hover transition-colors cursor-pointer"
                      title="Remove prompt"
                    >
                      <Trash2 className={ICON_SECTION.section.rowIcon} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {unavailablePrompt && <p role="alert">
              {promptsList.length >= MAX_PROMPTS
                ? 'Your prompts are full. Remove one to continue or clear your selection.'
                : 'That question was answered elsewhere. Choose another question or clear your selection.'}
              <button type="button" {...trackProps(UiElement.PROFILE_EDIT_PROMPT_REMOVE, { action: 'dismiss' })}
                onClick={() => { setSelectedPrompt(undefined); setNewPromptAnswer(''); }}>Clear selection</button>
            </p>}
            {canAddPrompt && (
              <fieldset disabled={savingProfile} className="min-w-0 space-y-3">
                <select
                  aria-label="Choose a prompt"
                  value={newPromptId}
                  onChange={(event) => {
                    trackUi(UiElement.SHARED_PROMPT_PRESET_SELECT, { context: Screen.PROFILE_EDIT });
                    setSelectedPrompt(event.target.value);
                  }}
                  className="field-input rounded-xl font-semibold bg-accent/5 text-sm"
                >
                  {unavailablePrompt && <option value={selectedPrompt} disabled>Choose another question</option>}
                  {availablePrompts.map((preset) => <option key={preset} value={preset}>{promptTitle(preset)}</option>)}
                </select>
                <textarea
                  aria-label="Your answer"
                  value={newPromptAnswer}
                  maxLength={ANSWER_LIMIT}
                  rows={3}
                  disabled={unavailablePrompt}
                  onChange={(event) => {
                    setSelectedPrompt(newPromptId);
                    setNewPromptAnswer(event.target.value);
                  }}
                  placeholder="Add a detail someone could ask you about."
                  className="field-input block min-w-0 rounded-xl resize-y focus:placeholder-transparent"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-text-secondary tabular-nums">{newPromptAnswer.length}/{ANSWER_LIMIT}</span>
                  <button
                    type="button"
                    onClick={addPrompt}
                    disabled={!newPromptAnswer.trim()}
                    {...trackProps(UiElement.PROFILE_EDIT_PROMPT_ADD)}
                    className="min-h-11 inline-flex items-center gap-2 px-4 bg-accent text-bg text-sm font-semibold rounded-xl hover:opacity-90 disabled:bg-surface-hover disabled:text-text-muted cursor-pointer disabled:cursor-default"
                  >
                    <Plus className="size-4" aria-hidden /> Add prompt
                  </button>
                </div>
              </fieldset>
            )}
          </section>
        </div>

        <div className="profile-basics grid gap-5">
            <section className="space-y-5 min-w-0 rounded-2xl bg-surface-card border border-border p-4 sm:p-5">
              <div>
                <h3 className="text-sm font-bold text-text flex items-center gap-2">
                  <User className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" />
                  About You
                </h3>
                <p className="mt-0.5 text-xs text-text-secondary leading-relaxed">
                  Personal basics shown on your profile.
                </p>
              </div>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-4">
                <Field label="Age">
                  <div className="field-input rounded-xl opacity-80" aria-readonly>
                    {displayAge ?? '—'}
                  </div>
                </Field>
                <Field label="Height (cm)">
                  <input
                    value={basic.height}
                    type="number"
                    min={50}
                    max={275}
                    step={1}
                    placeholder="e.g. 178"
                    onChange={(e) => setBasic((prev) => ({ ...prev, height: e.target.value }))}
                    className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                  />
                </Field>
              </div>

              <div className="space-y-2">
                <span className="text-xs font-semibold text-text-secondary block">
                  Your Gender *
                </span>
                <div className="flex flex-wrap gap-2">
                  {GENDER_OPTIONS.map((g) => (
                    <button
                      key={g.value}
                      type="button"
                      aria-pressed={gender === g.value}
                      onClick={() => setGender(g.value)}
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT)}
                      className={`flex-1 min-w-[5.5rem] whitespace-nowrap py-2 px-3 text-xs font-semibold rounded-xl border transition-all cursor-pointer ${
                        gender === g.value
                          ? 'bg-accent text-bg border-accent shadow-sm'
                          : 'border-border bg-surface text-text hover:border-accent/40 hover:bg-surface-hover'
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-xs font-semibold text-text-secondary block">
                  Who you&apos;d like to meet *
                </span>
                <div className="flex flex-wrap gap-2">
                  {GENDER_OPTIONS.map((g) => {
                    const active = interestedInGenders.includes(g.value);
                    return (
                      <button
                        key={g.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleInterestedIn(g.value)}
                        {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT)}
                        className={`flex-1 min-w-[5.5rem] whitespace-nowrap py-2 px-3 text-xs font-semibold rounded-xl border transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                          active
                            ? 'bg-accent text-bg border-accent shadow-sm'
                            : 'border-border bg-surface text-text hover:border-accent/40 hover:bg-surface-hover'
                        }`}
                      >
                        {active && <Check className="w-3 h-3" />}
                        {g.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <Field
                label="Bio / Story"
                badge={<ModerationBadge status={fieldStatus.bio || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
              >
                <textarea
                  ref={bioField}
                  value={basic.bio}
                  onChange={(e) => setBasic((prev) => ({ ...prev, bio: e.target.value }))}
                  placeholder="Share a hobby, a weekend ritual or something you’re looking forward to."
                  className="field-input rounded-xl min-h-24 resize-y focus:placeholder-transparent"
                />
              </Field>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-4">
                <Field
                  label="Work / Job"
                  badge={<ModerationBadge status={fieldStatus.work || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
                >
                  <input
                    value={basic.work}
                    onChange={(e) => setBasic((prev) => ({ ...prev, work: e.target.value }))}
                    placeholder="e.g. Architect"
                    className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                  />
                </Field>
                <Field
                  label="Education"
                  badge={<ModerationBadge status={fieldStatus.education || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
                >
                  <input
                    value={basic.education}
                    onChange={(e) => setBasic((prev) => ({ ...prev, education: e.target.value }))}
                    placeholder="e.g. IIT Delhi"
                    className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4">
                {(['hometown', 'currentLocation'] as const).map((key) => (
                  <div key={key} className="min-w-0">
                    <CitySearch
                      id={'profile-' + key}
                      label={key === 'hometown' ? 'Hometown' : 'Current Location'}
                      value={basic[key]}
                      element={UiElement.PROFILE_EDIT_CHOICE_SELECT}
                      badge={basic[key] && basic[key] === user[key] && (
                        <ModerationBadge status={fieldStatus[key] || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />
                      )}
                      onSelect={async ({ placeId }) => {
                        setResolvingCities(count => count + 1);
                        try {
                          // Autocomplete labels are suggestions. Only persist the storage-enabled lookup.
                          const city = await ProfileApi.getPlace(placeId);
                          if (scope !== lookupScope.current) return;
                          const label = city.label?.trim();
                          if (!label || label.length > 200) throw new Error('Invalid city label');
                          setBasic(prev => ({ ...prev, [key]: label }));
                        } finally {
                          if (scope === lookupScope.current) setResolvingCities(count => count - 1);
                        }
                      }}
                      onClear={() => setBasic((prev) => ({ ...prev, [key]: '' }))}
                    />
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-5 min-w-0 rounded-2xl bg-surface-card border border-border p-4 sm:p-5">
              <div>
                <h3 className="text-sm font-bold text-text flex items-center gap-2">
                  <Sparkles className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" />
                  Lifestyle &amp; Interests
                </h3>
                <p className="mt-0.5 text-xs text-text-secondary leading-relaxed">
                  Share your lifestyle, values, and passions.
                </p>
              </div>

              <div>
                {controls && userState?.matching.status === 'ON' && <>
                  <button type="button" className="text-sm font-semibold text-ig-blue mb-4" onClick={() => setPreferencesOpen(true)} data-track-exempt="disabled: edit matching preferences">Dating intention and match preferences</button>
                  <MatchPreferencesDialog open={preferencesOpen} onClose={() => setPreferencesOpen(false)} userId={user.id} />
                </>}
                <Field label="Relationship structure">
                  <select
                    value={optional.relationshipType}
                    onChange={(e) =>
                      setOptional((prev) => ({ ...prev, relationshipType: e.target.value }))
                    }
                    className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                  >
                  <option value="" disabled>Select</option>
                  {RELATIONSHIP_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  </select>
                </Field>
              </div>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-4">
              <Field label="Children">
                <select
                  value={optional.wantsKids}
                  onChange={(e) => setOptional((prev) => ({ ...prev, wantsKids: e.target.value }))}
                  className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                >
                  <option value="" disabled>Select</option>
                  {WANTS_KIDS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Family plans">
                <select
                  value={optional.familyPlans}
                  onChange={(e) => setOptional((prev) => ({ ...prev, familyPlans: e.target.value }))}
                  className="field-input rounded-xl min-w-0"
                >
                  <option value="" disabled>Select</option>
                  {FAMILY_PLANS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-4">
              <Field label="Smoking">
                <select
                  value={optional.smoking}
                  onChange={(e) => setOptional((prev) => ({ ...prev, smoking: e.target.value }))}
                  className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                >
                  <option value="" disabled>Select</option>
                  {SMOKING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Drinking">
                <select
                  value={optional.drinking}
                  onChange={(e) => setOptional((prev) => ({ ...prev, drinking: e.target.value }))}
                  className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                >
                  <option value="" disabled>Select</option>
                  {DRINKING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] gap-4">
              <Field label="Religion / Philosophy">
                <select
                  value={optional.religion}
                  onChange={(e) => setOptional((prev) => ({ ...prev, religion: e.target.value }))}
                  className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                >
                  <option value="" disabled>Select</option>
                  {RELIGION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Star Sign">
                <select
                  value={optional.starSign}
                  onChange={(e) => setOptional((prev) => ({ ...prev, starSign: e.target.value }))}
                  className="field-input rounded-xl min-w-0 focus:placeholder-transparent"
                >
                  <option value="" disabled>Select</option>
                  {STAR_SIGNS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-semibold text-text-secondary block">
                Languages You Speak ({selectedLanguages.length} selected)
              </label>
              <div className="flex flex-wrap gap-2">
                {LANGUAGE_PRESETS.map((lang) => {
                  const active = selectedLanguages.includes(lang.value);
                  return (
                    <button
                      key={lang.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleLanguage(lang.value)}
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT)}
                      className={`min-h-9 py-1.5 px-3 text-xs font-semibold rounded-full border transition-all ${
                        active
                          ? 'bg-accent text-bg border-accent shadow-sm'
                          : 'border-border bg-surface text-text-secondary hover:border-accent/40 hover:text-text hover:bg-surface-hover'
                      }`}
                    >
                      {lang.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div ref={interestsSection} tabIndex={-1} className="space-y-2">
              <label className="text-xs font-semibold text-text-secondary block">
                Interests & Passions ({selectedInterests.length} selected, plan limit {interestLimit})
              </label>
              <div className="flex flex-wrap gap-2">
                {INTEREST_PRESETS.map((interest) => {
                  const active = selectedInterests.includes(interest);
                  return (
                    <button
                      key={interest}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleInterest(interest)}
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT)}
                      className={`min-h-9 py-1.5 px-3 text-xs font-semibold rounded-full border transition-all ${
                        active
                          ? 'bg-accent text-bg border-accent shadow-sm'
                          : 'border-border bg-surface text-text-secondary hover:border-accent/40 hover:text-text hover:bg-surface-hover'
                      }`}
                    >
                      {interest}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </div>

        <section className="bg-surface-card border border-border rounded-2xl p-4 sm:p-6 space-y-3" aria-labelledby="birth-time-place-title">
          <h3
            id="birth-time-place-title"
            className="text-sm font-bold text-text flex items-center gap-2"
          >
            <MapPin className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" /> Birth time and place
          </h3>
          <div key={scope}>
            <BirthTimePlaceFields value={birthTimePlace} onChange={setBirthTimePlace} surface="profile"
              onResolving={setResolvingBirthplace} />
          </div>
        </section>

        {reviewCreation && <p role="alert">
          A matching profile was created elsewhere. Copy any unsaved details before reviewing it.
          <button type="button" className="ml-2 font-semibold text-accent"
            {...trackProps(UiElement.PROFILE_EDIT_SAVE, { action: 'dismiss' })}
            onClick={() => {
              if (useAppStore.getState().currentUser !== user) return;
              previousUser.current = undefined;
              setCurrentUser({ ...user });
            }}>Discard my changes and review</button>
        </p>}
      </div>
      </>
      )}
    </ProfileWorkspace>
  );
}

/**
 * Shown in Profile only while matching is not ON: provides an enable-matching toggle (disabling
 * matching is kept strictly in Settings).
 */
function MatchingStatusCard({
  matchingStatus,
  hasMatchingProfile,
  draftExpiresAt,
  discoveryEligible,
  building,
  busy,
  gaps,
  message,
  onBuild,
  onTurnOn,
  onOpenSettings,
}: {
  matchingStatus?: string;
  hasMatchingProfile: boolean;
  draftExpiresAt?: number;
  discoveryEligible: boolean;
  building: boolean;
  busy: boolean;
  gaps: string[];
  message: string | null;
  onBuild: () => void;
  onTurnOn: () => void;
  onOpenSettings?: () => void;
}) {
  if (matchingStatus === 'ON') return null;
  if (!discoveryEligible && !hasMatchingProfile) return null;
  const erasing = matchingStatus === 'ERASING';
  const handleToggle = () => {
    if (erasing || busy || !discoveryEligible) return;
    if (hasMatchingProfile) {
      onTurnOn();
    } else {
      onBuild();
    }
  };
  return (
    <section
      aria-labelledby="matching-status-title"
      className="bg-surface-card border border-border rounded-2xl p-6 space-y-3 text-text"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 id="matching-status-title" className="text-sm font-semibold flex items-center gap-2">
            <Heart className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" />
            {erasing ? MATCHING_COPY.erasingTitle : 'Enable matching'}
          </h2>
          <p className="text-xs text-text-secondary leading-relaxed">
            {erasing
              ? MATCHING_COPY.erasingBody
              : !discoveryEligible
                ? `Discovery on web requires ${subscriptionTierDisplayName(SubscriptionTier.INFINITY)}. You can still manage your draft or view settings.`
                : hasMatchingProfile
                  ? draftNotice(draftExpiresAt)
                  : 'Matching is off, so you use OneHook for chats only. Turn on matching to build a matching profile and find someone new in Discover; it stays private until enabled.'}
          </p>
        </div>
        {!erasing && discoveryEligible && (
          <button
            type="button"
            role="switch"
            aria-checked={false}
            aria-labelledby="matching-status-title"
            disabled={busy}
            onClick={handleToggle}
            {...(hasMatchingProfile
              ? trackProps(UiElement.SETTINGS_MATCHING_ENABLE, { context: Screen.PROFILE })
              : trackProps(UiElement.PROFILE_MATCHING_OPEN))}
            className="relative inline-flex h-6 w-11 shrink-0 rounded-full bg-border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <span
              aria-hidden="true"
              className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform"
            />
          </button>
        )}
      </div>
      {!erasing && (
        <>
          {gaps.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-red-600 space-y-0.5" aria-label="What your matching profile still needs">
              {gaps.map((g) => (
                <li key={g}>{gapCopy(g)}</li>
              ))}
            </ul>
          )}
          {message && gaps.length === 0 && <p className="text-xs text-red-600" role="alert">{message}</p>}
          {busy && <p role="status" className="text-xs text-text-secondary">Getting your matches ready…</p>}
          {(onOpenSettings || (!hasMatchingProfile && !building)) && (
            <div className="flex flex-wrap gap-2">
              {!hasMatchingProfile && !building && (
                <button
                  type="button"
                  onClick={onBuild}
                  {...trackProps(UiElement.SETTINGS_MATCHING_PROFILE_OPEN, { context: Screen.PROFILE })}
                  className="py-2 px-4 bg-accent text-bg text-xs font-semibold rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
                >
                  Build a matching profile
                </button>
              )}
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  {...trackProps(UiElement.PROFILE_SETTINGS_OPEN, { context: Screen.PROFILE })}
                  className="py-2 px-4 border border-border text-xs font-semibold rounded-lg hover:bg-surface-hover transition-colors cursor-pointer"
                >
                  Matching settings
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Field({ label, badge, children }: { label: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-text-secondary">{label}</span>
        {badge}
      </div>
      {children}
    </label>
  );
}
