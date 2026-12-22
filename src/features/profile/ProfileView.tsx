import React, {
  useCallback,
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from 'react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { motion } from 'motion/react';
import {
  CheckCircle2,
  Plus,
  Trash2,
  Image as ImageIcon,
  GripVertical,
  Volume2,
  Play,
  Pause,
  Mic,
  Briefcase,
  GraduationCap,
  MapPin,
  Sparkles,
  AudioLines,
  MessageSquareText,
  Check,
  Eye,
  Heart,
  User,
} from 'lucide-react';
import { SubscriptionTier, type UserProfile } from '../../types';
import { ProfileApi } from '../../api/profile';
import { matchingSetupFields } from './matching-setup';
import { CitySearch } from '../../components/profile/CitySearch';
import { ChatProfileCard } from './ChatProfileCard';
import { type GalleryEdit, avatarVerdict, canDeletePhoto, canUsePhoto, finishPhotoChange, gallery, needsAnotherPhoto, pictureError, promotePhoto, rejectedPicture, rejectedSlot, uploadGalleryPhoto } from './profile-photos';
import { usePictureConfirmation } from './usePictureConfirmation';
import { ICON_SECTION } from '../../lib/icon-tokens';
import {
  BirthTimePlaceFields,
  birthTimePlaceUpdate,
  fromApiBirthTimePlace,
  type BirthTimePlace,
} from '../../components/onboarding/BirthTimePlaceFields';
import { hasDiscoveryAccess } from '../../lib/app-mode';
import { errorCode, errorMessage } from '../../lib/api-errors';
import { MATCHING_COPY, draftNotice, gapCopy, useMatchingMode } from '../settings/matching-mode';
import { useAppStore } from '../../store/app-store';
import { useToast } from '../../components/common/Toast';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { ProfilePhoto } from '../../components/common/ProfileMedia';
import { ownerModeration } from '../../lib/profile-model';
import { useVoiceSource } from '../../utils/media-url';
import { ModerationBadge } from '../../components/ui/ModerationBadge';
import { AudioRecorder } from '../../components/profile/AudioRecorder';
import { ProfilePreviewModal } from '../../components/profile/ProfilePreviewModal';
import { ProfilePreviewHoverCard } from '../../components/profile/ProfilePreviewHoverCard';
import type { DiscoveryProfileData } from '../discovery/DiscoveryCard';
import { PhotoStatsBadge, useMyPhotoStats } from '../../components/profile/PhotoStatsBadge';
import { usePhotoLightbox } from '../../components/common/PhotoLightbox';
import { UiElement, trackProps, trackUi, Screen } from '../../lib/analytics/analytics';


const GENDER_OPTIONS = [
  { value: 'MALE', label: 'Man' },
  { value: 'FEMALE', label: 'Woman' },
  { value: 'NON_BINARY', label: 'Non-binary' },
];

const RELATIONSHIP_OPTIONS = [
  { value: 'MONOGAMOUS', label: 'Serious relationship (Monogamous)' },
  { value: 'CASUAL', label: 'Casual dating' },
  { value: 'OPEN', label: 'Open relationship' },
  { value: 'POLYAMOROUS', label: 'Polyamorous' },
  { value: 'ETHICALLY_NON_MONOGAMOUS', label: 'Ethically non-monogamous' },
  { value: 'NOT_SURE_YET', label: 'Not sure yet' },
];

const WANTS_KIDS_OPTIONS = [
  { value: 'OPEN', label: 'Open to children' },
  { value: 'YES', label: 'Want children' },
  { value: 'NO', label: 'Don’t want children' },
  { value: 'NOT_SURE', label: 'Not sure' },
];

const FAMILY_PLANS_OPTIONS = [
  { value: 'STARTING_SOON', label: 'Starting a family soon' },
  { value: 'IN_FUTURE', label: 'Want kids in the future' },
  { value: 'NOT_INTERESTED', label: 'Not interested in kids' },
  { value: 'ALREADY_HAVE', label: 'Already have kids' },
  { value: 'OPEN', label: 'Open to family plans' },
];

const SMOKING_OPTIONS = [
  { value: '', label: 'Select' },
  { value: 'NEVER', label: 'Never' },
  { value: 'SOCIALLY', label: 'Socially' },
  { value: 'REGULARLY', label: 'Regularly' },
  { value: 'TRYING_TO_QUIT', label: 'Trying to quit' },
];

const DRINKING_OPTIONS = [
  { value: '', label: 'Select' },
  { value: 'SOCIALLY', label: 'Socially' },
  { value: 'NEVER', label: 'Never' },
  { value: 'REGULARLY', label: 'Regularly' },
  { value: 'PREFER_NOT_TO_SAY', label: 'Prefer not to say' },
];

const RELIGION_OPTIONS = [
  { value: '', label: 'Select Religion / Philosophy' },
  { value: 'SPIRITUAL', label: 'Spiritual' },
  { value: 'AGNOSTIC', label: 'Agnostic' },
  { value: 'ATHEIST', label: 'Atheist' },
  { value: 'HINDU', label: 'Hindu' },
  { value: 'CHRISTIAN', label: 'Christian' },
  { value: 'CATHOLIC', label: 'Catholic' },
  { value: 'BUDDHIST', label: 'Buddhist' },
  { value: 'JEWISH', label: 'Jewish' },
  { value: 'MUSLIM', label: 'Muslim' },
  { value: 'SIKH', label: 'Sikh' },
  { value: 'OTHER', label: 'Other' },
  { value: 'PREFER_NOT_TO_SAY', label: 'Prefer not to say' },
];

const STAR_SIGNS = [
  { value: '', label: 'Select Star Sign' },
  { value: 'ARIES', label: 'Aries' },
  { value: 'TAURUS', label: 'Taurus' },
  { value: 'GEMINI', label: 'Gemini' },
  { value: 'CANCER', label: 'Cancer' },
  { value: 'LEO', label: 'Leo' },
  { value: 'VIRGO', label: 'Virgo' },
  { value: 'LIBRA', label: 'Libra' },
  { value: 'SCORPIO', label: 'Scorpio' },
  { value: 'SAGITTARIUS', label: 'Sagittarius' },
  { value: 'CAPRICORN', label: 'Capricorn' },
  { value: 'AQUARIUS', label: 'Aquarius' },
  { value: 'PISCES', label: 'Pisces' },
];

const PROMPT_PRESETS = [
  'A boundary of mine is...',
  'Dating me looks like...',
  'Typical Sunday looks like...',
  'I won’t stop talking about...',
  'The most spontaneous thing I’ve done...',
  'My simple pleasures in life...',
  'Together, we could...',
  'The key to my heart is...',
];

const INTEREST_ENUM_MAP: Record<string, string> = {
  'Travel': 'TRAVEL',
  'Fitness': 'FITNESS',
  'Art & Design': 'ART',
  'Coffee': 'COFFEE',
  'Music': 'MUSIC',
  'Tech': 'TECHNOLOGY',
  'Cinema': 'MOVIES',
  'Reading': 'READING',
  'Cooking': 'COOKING',
  'Outdoors': 'NATURE',
  'Photography': 'PHOTOGRAPHY',
  'Gaming': 'GAMING',
  'Yoga': 'YOGA',
  'Wine & Dining': 'WINE',
  'Running': 'RUNNING',
  'Podcasts': 'WELLNESS',
  'Dogs': 'ANIMALS',
  'Cats': 'ANIMALS',
};

// A blank field is a choice the member has not made. Keep it out of both the
// Discovery preview and unrelated profile writes, including after an account switch.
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
  return (user.interests ?? []).map((value) =>
    Object.keys(INTEREST_ENUM_MAP).find((key) => INTEREST_ENUM_MAP[key] === value) ?? value
  );
}

const INTEREST_PRESETS = [
  'Travel', 'Fitness', 'Art & Design', 'Coffee', 'Music', 'Tech',
  'Cinema', 'Reading', 'Cooking', 'Outdoors', 'Photography', 'Gaming',
  'Yoga', 'Wine & Dining', 'Running', 'Podcasts', 'Dogs', 'Cats',
];

const LANGUAGE_PRESETS = [
  { value: 'ENGLISH', label: 'English' },
  { value: 'HINDI', label: 'Hindi' },
  { value: 'SPANISH', label: 'Spanish' },
  { value: 'FRENCH', label: 'French' },
  { value: 'GERMAN', label: 'German' },
  { value: 'CHINESE', label: 'Chinese' },
  { value: 'JAPANESE', label: 'Japanese' },
  { value: 'KOREAN', label: 'Korean' },
  { value: 'ARABIC', label: 'Arabic' },
  { value: 'PORTUGUESE', label: 'Portuguese' },
  { value: 'RUSSIAN', label: 'Russian' },
  { value: 'ITALIAN', label: 'Italian' },
];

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
    requestAnimationFrame(() => matchingSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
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
  const tierLabel = userState?.subscriptionTier
    ? subscriptionTierDisplayName(userState.subscriptionTier)
    : '—';
  const { showToast } = useToast();
  const fieldStatus = user.fieldModerationStatus || {};

  // Owner-only photo stats (identity from the JWT server-side) + full-screen viewer for own photos.
  // No trackContext: the owner's own full-screen opens are not counted.
  const photoStats = useMyPhotoStats(user.pictures);

  const photosSection = useRef<HTMLElement>(null);
  const [changingPicture, setChangingPicture] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const { confirm, dialog, extraPhoto } = usePictureConfirmation(user.id, changingPicture,
    user.pictureTransforms?.[changingPicture ?? ''], needsAnotherPhoto(user));
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const replaceRejected = rejectedSlot(user) >= 0;
  const [unfinished, setUnfinished] = useState<{ owner: string; avatar: string; edit: GalleryEdit } | null>(null);
  const retry = unfinished?.owner === user.id && unfinished.avatar === user.avatarKey ? unfinished : null;
  const [resolvingBirthplace, setResolvingBirthplace] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [showAudioRecorder, setShowAudioRecorder] = useState(false);
  const [showFullPreview, setShowFullPreview] = useState(false);
  const closePreview = useCallback(() => setShowFullPreview(false), []);
  const [isHoveringAvatar, setIsHoveringAvatar] = useState(false);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The server mirrors the chat avatar at index zero. All photo actions persist immediately.
  const photos = gallery(user);
  const photoBusy = Boolean(changingPicture || uploadingPhoto || savingProfile || chatBusy || uploadingAudio);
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

  const [promptsList, setPromptsList] = useState(user.prompts ?? []);
  const [selectedPrompt, setSelectedPrompt] = useState<string>();
  const [newPromptAnswer, setNewPromptAnswer] = useState('');
  const availablePrompts = PROMPT_PRESETS.filter((preset) => !promptsList.some((p) => p.promptId === preset));
  const newPromptId = selectedPrompt && availablePrompts.includes(selectedPrompt) ? selectedPrompt : availablePrompts[0];
  const canAddPrompt = Boolean(newPromptId && promptsList.length < PROMPT_PRESETS.length);
  const promptsToSave = canAddPrompt && newPromptAnswer.trim()
    ? [...promptsList, { promptId: newPromptId, answer: newPromptAnswer.trim() }]
    : promptsList;

  const [gender, setGender] = useState(user.gender ?? '');
  const [interestedInGenders, setInterestedInGenders] = useState<string[]>(
    user.interestedIn ?? []
  );

  const [basic, setBasic] = useState({
    bio: user.bio || '',
    work: user.work || '',
    education: user.education || '',
    hometown: user.hometown || '',
    currentLocation: user.currentLocation || '',
    height: user.height ? String(user.height) : '',
  });

  // Age comes from the chat profile's birth date (edited in ChatProfileCard).
  const displayAge = user.age;

  const [optional, setOptional] = useState(() => optionalFields(user));
  const [selectedInterests, setSelectedInterests] = useState(() => interestLabels(user));
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>(user.languages ?? []);

  // Optional birth time and place: matching-profile only (owner only, erased with it).
  const [birthTimePlace, setBirthTimePlace] = useState<BirthTimePlace>(
    fromApiBirthTimePlace(user.birthTimePlace)
  );

  useEffect(() => {
    if (!user) return;
    const previous = previousUser.current;
    previousUser.current = user;
    if (previous && previous.id === user.id) {
      // Reconcile moderation removals without discarding unsaved edits to other fields.
      if (previous.audioPrompt && !user.audioPrompt && audioPromptKey === previous.audioPrompt) {
        setAudioPromptKey('');
        setAudioPreviewUrl('');
        setIsPlayingAudio(false);
      }
      if (previous.prompts?.length) {
        setPromptsList(draft => draft.filter(p =>
          !previous.prompts?.some(old => old.promptId === p.promptId && old.answer === p.answer) ||
          user.prompts?.some(current => current.promptId === p.promptId)));
      }
      setBasic(draft => {
        const next = { ...draft };
        for (const key of ['bio', 'work', 'education', 'hometown', 'currentLocation'] as const) {
          if (previous[key] && !user[key] && draft[key] === previous[key]) next[key] = '';
        }
        return next;
      });
      return;
    }
    // Initial render or a different signed-in account.
    setAudioPreviewUrl('');
    setAudioPromptKey(user.audioPrompt || '');
    setPromptsList(user.prompts ?? []);
    setNewPromptAnswer('');
    setSelectedPrompt(undefined);
    setGender(user.gender ?? '');
    setInterestedInGenders(
      user.interestedIn ?? []
    );

    setBasic({
      bio: user.bio || '',
      work: user.work || '',
      education: user.education || '',
      hometown: user.hometown || '',
      currentLocation: user.currentLocation || '',
      height: user.height ? String(user.height) : '',
    });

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
    setSelectedInterests((prev) =>
      prev.includes(interest) ? prev.filter((i) => i !== interest) : [...prev, interest]
    );
  };

  const toggleLanguage = (lang: string) => {
    setSelectedLanguages((prev) =>
      prev.includes(lang) ? (prev.length > 1 ? prev.filter((l) => l !== lang) : prev) : [...prev, lang]
    );
  };

  const addPrompt = () => {
    if (!canAddPrompt || !newPromptAnswer.trim()) return;
    setPromptsList(promptsToSave);
    setSelectedPrompt(undefined);
    setNewPromptAnswer('');
  };

  const removePrompt = (promptId: string) => {
    setPromptsList((prev) => prev.filter((p) => p.promptId !== promptId));
  };

  const numberOrUndefined = (value: string) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  };

  /**
   * `PUT /profile/matching` (a patch-merge). It stays a DRAFT until matching is turned on; every edit
   * restarts the draft's 30-day clock, which the response carries.
   */
  const saveMatching = async (patch: Parameters<typeof ProfileApi.upsertMatching>[0]) => {
    try {
      const res = await ProfileApi.upsertMatching(patch);
      const latest = useAppStore.getState().currentUser;
      if (latest?.id !== user.id) return res;
      setCurrentUser({
        ...latest,
        matchingStatus: res.status,
        lastEditedAt: res.lastEditedAt,
        draftExpiresAt: res.draftExpiresAt,
      });
      return res;
    } catch (err) {
      if (errorCode(err) === 'MATCHING_ERASING') {
        showToast(MATCHING_COPY.erasingConflict, 'error');
      }
      throw err;
    }
  };

  const turnOnMatching = async () => {
    setEnableMessage(null);
    const result = await matchingMode.enable();
    if (result.ok) {
      showToast('Matching is on.', 'success');
    } else {
      setEnableMessage(result.message);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || photoBusy || retry || (!replaceRejected && photos.length >= 6)) return;
    setUploadingPhoto(true);
    try {
      const updated = await uploadGalleryPhoto(user, file, confirm, checkOwner);
      if (!updated) return;
      setCurrentUser(updated);
      void onSaved?.();
      showToast('Photo uploaded — screening for safety…', 'success');
    } catch (err) {
      showToast(errorMessage(err, 'Failed to upload photo.'), 'error');
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemovePhoto = async (index: number) => {
    const removed = photos[index];
    if (!removed || photoBusy || retry || !canDeletePhoto(user, removed)) return;
    const pictures = photos.filter(key => key !== removed);
    setChangingPicture(removed);
    try {
      const pictureTransforms = { ...user.pictureTransforms };
      delete pictureTransforms[removed];
      await saveMatching({ pictures, pictureTransforms });
      const latest = useAppStore.getState().currentUser;
      if (latest?.id !== user.id) return;
      const fieldModerationStatus = { ...latest.fieldModerationStatus };
      delete fieldModerationStatus[removed];
      setCurrentUser({ ...latest, pictures, photos: pictures, pictureTransforms, fieldModerationStatus });
      void onSaved?.();
      showToast('Photo removed.', 'success');
    } catch {
      showToast('Could not remove photo.', 'error');
    } finally {
      setChangingPicture(null);
    }
  };

  const handleAudioBlobUpload = async (file: Blob) => {
    setUploadingAudio(true);
    try {
      const key = await ProfileApi.uploadMedia(file, 'MATCHING');

      await saveMatching({ audioPrompt: key });
      setAudioPromptKey(key);
      setAudioPreviewUrl(URL.createObjectURL(file));
      setPlaybackProgress(0);
      setAudioDuration(0);
      const latest = useAppStore.getState().currentUser;
      if (latest?.id === user.id) {
        // New media triggers asynchronous moderation server-side. Reflect that honestly rather than
        // showing an approved (or stale) badge: mark the new key PENDING and escalate the overall
        // status. The real per-field verdict replaces this on the next profile fetch.
        const nextFieldStatus = {
          ...(latest.fieldModerationStatus || {}),
          [key]: 'PENDING',
          audioPrompt: 'PENDING',
        };
        setCurrentUser({
          ...latest,
          audioPrompt: key,
          fieldModerationStatus: nextFieldStatus,
          moderationStatus: 'PENDING_MEDIA',
        });
      }
      showToast('Voice note uploaded — screening for safety…', 'success');
    } catch (err: any) {
      console.error('Audio upload error:', err);
      showToast(errorMessage(err, 'Failed to upload voice note.'), 'error');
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
      await saveMatching({ audioPrompt: '' });
      setAudioPromptKey('');
      setAudioPreviewUrl('');
      setPlaybackProgress(0);
      setAudioDuration(0);
      const latest = useAppStore.getState().currentUser;
      if (latest?.id === user.id) {
        const nextFieldStatus = { ...(latest.fieldModerationStatus || {}) };
        delete nextFieldStatus.audioPrompt;
        if (oldKey) delete nextFieldStatus[oldKey];
        setCurrentUser({
          ...latest,
          audioPrompt: undefined,
          fieldModerationStatus: nextFieldStatus,
        });
      }
      showToast('Voice note removed.', 'success');
    } catch {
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

  const checkOwner = () => {
    const state = useAppStore.getState();
    if (state.currentUser?.id !== user.id || state.userState?.matching.status === 'ERASING') {
      throw new Error('Profile changed');
    }
  };

  const setPrimaryPhoto = async (key: string) => {
    if (photoBusy || retry || erasing) return;
    setChangingPicture(key);
    try {
      const result = await promotePhoto(user, key, confirm, checkOwner, extraPhoto);
      if (!result) return;
      checkOwner();
      if (result.user.id !== user.id) return;
      setCurrentUser(result.user);
      if (result.unfinished) {
        setUnfinished({ owner: user.id, avatar: result.user.avatarKey!, edit: result.unfinished });
        return;
      }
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
    if (photoBusy || retry || erasing || !photos[from] || !photos[to] || from === to) return;
    if (user.avatarKey && (from === 0 || to === 0)) {
      const candidate = photos[Math.max(from, to)];
      if (canUsePhoto(user, candidate)) await setPrimaryPhoto(candidate);
      else showToast('Only an approved photo can become your main photo.', 'error');
      return;
    }
    const pictures = [...photos];
    pictures.splice(to, 0, pictures.splice(from, 1)[0]);
    setChangingPicture(photos[from]);
    try {
      checkOwner();
      await saveMatching({ pictures });
      checkOwner();
      const latest = useAppStore.getState().currentUser!;
      setCurrentUser({ ...latest, pictures, photos: pictures });
      void onSaved?.();
    } catch {
      showToast('Could not reorder photos. Please try again.', 'error');
    } finally {
      setChangingPicture(null);
    }
  };

  const dropTarget = (x: number, y: number) => {
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-photo-slot]');
    return tile && photosSection.current?.contains(tile) ? Number(tile.dataset.photoSlot) : -1;
  };

  const finishGallery = async () => {
    if (!retry || photoBusy) return;
    setChangingPicture(retry.avatar);
    try {
      checkOwner();
      const updated = await finishPhotoChange(user, retry.edit, checkOwner);
      checkOwner();
      setCurrentUser(updated);
      setUnfinished(null);
      void onSaved?.();
    } catch {
      showToast('Could not finish updating the gallery. Please try again.', 'error');
    } finally {
      setChangingPicture(null);
    }
  };

  const finalInterests = selectedInterests.map(
    (i) => INTEREST_ENUM_MAP[i] || i.toUpperCase().replace(/[\s&-]+/g, '_')
  );
  const finalLanguages = selectedLanguages.map((l) => l.toUpperCase().replace(/[\s&-]+/g, '_'));

  const handleSaveMatchingDetails = async () => {
    if (savingProfile || resolvingBirthplace || showAudioRecorder) return;
    setSavingProfile(true);

    const trimmedBio = basic.bio.trim();
    const trimmedWork = basic.work.trim();
    const trimmedEducation = basic.education.trim();
    const trimmedHometown = basic.hometown.trim();
    const trimmedLocation = basic.currentLocation.trim();

    // Sent only when it changed (omitted keeps what is stored); it replaces the stored value whole,
    // and `{}` clears it.
    const birthTimePlaceEdit = birthTimePlaceUpdate(birthTimePlace, user.birthTimePlace);

    const profilePayload: Parameters<typeof ProfileApi.upsertMatching>[0] = {
      // Display name and birth date belong to the chat profile (ChatProfileCard), not here.
      bio: trimmedBio,
      gender: gender || undefined,
      ...(!hasMatchingProfile && userState?.matching.status !== 'ON'
        ? matchingSetupFields(interestedInGenders)
        : { interestedIn: interestedInGenders.length > 0 ? interestedInGenders : undefined }),
      // Photos are saved separately. A details edit must not replay a stale gallery.
      // Send the actual key, or an explicit blank string to CLEAR it. `|| undefined` would omit the
      // field and the null-coalescing merge would keep a previously-removed voice note (see
      // handleRemoveAudio) — a blank string is the backend's "delete this" signal.
      audioPrompt: audioPromptKey,
      ...(promptsToSave.length || user.prompts?.length ? { prompts: promptsToSave } : {}),
      work: trimmedWork || undefined,
      education: trimmedEducation || undefined,
      ...(trimmedHometown !== (user.hometown ?? '').trim() ? { hometown: trimmedHometown } : {}),
      ...(trimmedLocation !== (user.currentLocation ?? '').trim() ? { currentLocation: trimmedLocation } : {}),
      height: numberOrUndefined(basic.height),
      relationshipType: optional.relationshipType || undefined,
      wantsKids: optional.wantsKids || undefined,
      familyPlans: optional.familyPlans || undefined,
      smokingStatus: optional.smoking || undefined,
      drinkingStatus: optional.drinking || undefined,
      religion: optional.religion || undefined,
      starSign: optional.starSign || undefined,
      interests: finalInterests.length > 0 ? finalInterests : undefined,
      languages: finalLanguages.length > 0 ? finalLanguages : undefined,
      ...birthTimePlaceEdit,
    };

    // Detect moderated text changes to show optimistic 'PENDING' (Under Review) status immediately
    const nextFieldStatus: Record<string, string> = { ...(user?.fieldModerationStatus || {}) };
    let anyTextChanged = false;

    const checkFieldChanged = (key: string, newVal: string, oldVal?: string) => {
      if (newVal !== (oldVal || '').trim()) {
        if (newVal) nextFieldStatus[key] = 'PENDING';
        else delete nextFieldStatus[key];
        anyTextChanged = true;
      }
    };

    checkFieldChanged('bio', trimmedBio, user?.bio);
    checkFieldChanged('work', trimmedWork, user?.work);
    checkFieldChanged('education', trimmedEducation, user?.education);
    checkFieldChanged('hometown', trimmedHometown, user?.hometown);
    checkFieldChanged('currentLocation', trimmedLocation, user?.currentLocation);

    const oldPromptsJson = JSON.stringify(user?.prompts || []);
    const newPromptsJson = JSON.stringify(promptsToSave);
    if (oldPromptsJson !== newPromptsJson) {
      promptsToSave.forEach((p, idx) => {
        nextFieldStatus['prompt:' + p.promptId] = 'PENDING';
        nextFieldStatus['prompt:' + idx] = 'PENDING';
      });
      anyTextChanged = true;
    }

    let anyMediaChanged = false;
    if (audioPromptKey !== (user?.audioPrompt || '')) {
      if (audioPromptKey) {
        nextFieldStatus['audioPrompt'] = 'PENDING';
        nextFieldStatus[audioPromptKey] = 'PENDING';
        anyMediaChanged = true;
      }
    }

    try {
      await saveMatching(profilePayload);
      const latest = useAppStore.getState().currentUser;
      if (latest?.id !== user.id) return;
      setCurrentUser({
        ...latest,
        bio: trimmedBio,
        gender,
        interestedIn: interestedInGenders,
        audioPrompt: audioPromptKey,
        prompts: promptsToSave,
        work: trimmedWork || undefined,
        education: trimmedEducation || undefined,
        hometown: trimmedHometown || undefined,
        currentLocation: trimmedLocation || undefined,
        height: numberOrUndefined(basic.height),
        relationshipType: optional.relationshipType,
        wantsKids: optional.wantsKids,
        familyPlans: optional.familyPlans || undefined,
        smokingStatus: optional.smoking,
        drinkingStatus: optional.drinking,
        religion: optional.religion,
        starSign: optional.starSign,
        interests: finalInterests,
        languages: finalLanguages,
        ...(birthTimePlaceEdit.birthTimePlace
          ? {
              birthTimePlace:
                Object.keys(birthTimePlaceEdit.birthTimePlace).length > 0
                  ? birthTimePlaceEdit.birthTimePlace
                  : undefined,
            }
          : {}),
        fieldModerationStatus: nextFieldStatus,
        moderationStatus: anyMediaChanged
          ? anyTextChanged
            ? 'PENDING_REVIEW'
            : 'PENDING_MEDIA'
          : anyTextChanged
          ? user.moderationStatus === 'APPROVED' || !user.moderationStatus
            ? 'PENDING_TEXT'
            : 'PENDING_REVIEW'
          : user.moderationStatus,
      });
      setPromptsList(promptsToSave);
      setSelectedPrompt(undefined);
      setNewPromptAnswer('');
      showToast('Profile updated successfully!', 'success');
      void onSaved?.();
    } catch (err) {
      if (errorCode(err) === 'MATCHING_ERASING') return;
      const message = errorMessage(err, '');
      showToast(message.startsWith('birthTimePlace.') ? message : 'Profile save failed — please try again.', 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const primaryPhoto = photos[0];

  const previewPhotos = photos.filter((key) => !rejectedPicture(
    key === user.avatarKey ? avatarVerdict(user) : fieldStatus[key]
  ));
  const previewProfileData: DiscoveryProfileData = {
    id: user.id,
    name: user.displayName || user.name || 'Anonymous',
    displayName: user.displayName || user.name || 'Anonymous',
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

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="max-w-4xl mx-auto space-y-6 pb-20"
    >
      <div className="bg-surface-card text-text rounded-2xl">
        {dialog}
        <ChatProfileCard user={user} onSaved={onSaved} busy={photoBusy || Boolean(retry)} onBusy={setChatBusy}
          onChoosePhoto={showEditor && hasApproved ? () => {
            photosSection.current?.scrollIntoView?.({ block: 'start' });
            photosSection.current?.querySelector<HTMLButtonElement>('[data-primary-photo]')?.focus({ preventScroll: true });
          } : undefined} />
      </div>

      {(discoveryEligible || hasMatchingProfile) && (
        <div ref={matchingSectionRef} className="scroll-mt-4 empty:hidden">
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

      <div className="space-y-6 text-text">
        {/* Matching showcase summary card */}
        <section className="bg-surface-card border border-border rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-5">
            <div
              className="relative self-center sm:self-start shrink-0"
              onMouseEnter={() => {
                if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
                hoverTimeoutRef.current = setTimeout(() => {
                  setIsHoveringAvatar(true);
                }, 250);
              }}
              onMouseLeave={() => {
                if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
                hoverTimeoutRef.current = setTimeout(() => {
                  setIsHoveringAvatar(false);
                }, 300);
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setIsHoveringAvatar(false);
                  setShowFullPreview(true);
                }}
                {...trackProps(UiElement.PROFILE_PREVIEW_OPEN)}
                className="relative w-20 h-20 rounded-full overflow-hidden border-2 border-border hover:border-accent bg-surface cursor-pointer transition-all"
                title="Preview how your profile appears"
              >
                {primaryPhoto ? (
                  <span className="flex items-center w-full h-full">
                    <ProfilePhoto src={primaryPhoto} transform={user.pictureTransforms?.[primaryPhoto]}
                      alt={user.displayName ?? 'Main photo'} />
                  </span>
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-text-muted">
                    <ImageIcon className="w-8 h-8" />
                  </div>
                )}
              </button>

              <ProfilePreviewHoverCard
                isVisible={isHoveringAvatar && !showFullPreview}
                profileData={previewProfileData}
                onClickFullPreview={() => {
                  setIsHoveringAvatar(false);
                  setShowFullPreview(true);
                }}
              />
            </div>

            <div className="flex-1 min-w-0 text-center sm:text-left space-y-2">
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                <h2 className="text-lg font-bold text-text">
                  {user.displayName || 'Anonymous'}, {displayAge ?? '—'}
                </h2>
                {user.verified && (
                  <CheckCircle2 className="w-4 h-4 text-ig-blue fill-ig-blue shrink-0" />
                )}
                <span className="px-2.5 py-0.5 bg-surface border border-border rounded-full text-[11px] font-semibold text-text-secondary">
                  {tierLabel}
                </span>
                <ModerationBadge
                  status={effectiveModerationStatus}
                  rejectionLabel="Needs changes"
                  showLabel
                  className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                />
              </div>

              {(basic.work || basic.education || basic.hometown) && (
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3 text-xs text-text-secondary">
                  {basic.work && (
                    <span className="flex items-center gap-1">
                      <Briefcase className={ICON_SECTION.section.actionIcon} /> {basic.work}
                    </span>
                  )}
                  {basic.education && (
                    <span className="flex items-center gap-1">
                      <GraduationCap className={ICON_SECTION.section.actionIcon} /> {basic.education}
                    </span>
                  )}
                  {basic.hometown && (
                    <span className="flex items-center gap-1">
                      <MapPin className={ICON_SECTION.section.actionIcon} /> {basic.hometown}
                    </span>
                  )}
                </div>
              )}

              {basic.bio && (
                <p className="text-xs text-text-secondary leading-relaxed line-clamp-2">
                  {basic.bio}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowFullPreview(true)}
              {...trackProps(UiElement.PROFILE_PREVIEW_OPEN)}
              className="self-center sm:self-start shrink-0 px-4 py-2 bg-surface hover:bg-surface-hover border border-border text-xs font-semibold rounded-xl transition-colors flex items-center gap-2 cursor-pointer text-text"
            >
              <Eye className={ICON_SECTION.section.rowIcon} /> Preview Profile
            </button>
          </div>
        </section>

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
              disabled={photoBusy || Boolean(retry) || (!replaceRejected && photos.length >= 6)}
              {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
              className="py-2 px-3.5 bg-accent text-bg text-xs font-semibold rounded-xl hover:opacity-90 transition-opacity flex items-center gap-1.5 disabled:opacity-40 cursor-pointer shrink-0 whitespace-nowrap"
            >
              {uploadingPhoto ? <LoadingSpinner /> : <Plus className={ICON_SECTION.section.actionIcon} />} {replaceRejected ? 'Replace rejected' : 'Add photo'}
            </button>
          </div>

          {retry && (
            <div role="alert" className="text-sm">
              Main photo saved. Retry to finish saving the gallery.
              <button type="button" onClick={() => void finishGallery()} disabled={photoBusy}
                {...trackProps(UiElement.PROFILE_EDIT_PHOTO_SET_PRIMARY)}
                className="ml-2 font-semibold underline cursor-pointer">Retry</button>
            </div>
          )}
          <div className="grid grid-cols-2 min-[420px]:grid-cols-3 gap-2">
            {photos.map((photo, index) => (
              <div
                key={photo}
                data-photo-slot={index}
                draggable={photos.length > 1 && !photoBusy && !retry}
                onDragStart={event => {
                  if (photoBusy || retry) { event.preventDefault(); return; }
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
                      disabled={photoBusy || Boolean(retry)}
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
                      disabled={photoBusy || Boolean(retry)} aria-label={`Remove photo ${index + 1}`}
                      {...trackProps(UiElement.PROFILE_EDIT_PHOTO_REMOVE)}
                      className="absolute top-1 right-1 p-3 rounded-xl bg-black/70 hover:bg-red-600 text-white cursor-pointer">
                      <Trash2 className={ICON_SECTION.section.rowIcon} />
                    </button>
                  )}
                </div>
                <div className="min-h-11 flex flex-col items-center justify-center text-xs">
                  {canUsePhoto(user, photo) ? (
                    <button type="button" data-primary-photo onClick={() => void setPrimaryPhoto(photo)}
                      disabled={photoBusy || Boolean(retry)} aria-label={`Set photo ${index + 1} as profile picture`}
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
                  disabled={photoBusy || Boolean(retry)}
                  aria-label={'Add photo, slot ' + (photos.length + i + 1)}
                  {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
                  className="flex flex-col items-center justify-center min-w-0 rounded-xl border border-dashed border-border text-text-muted hover:bg-surface-hover disabled:opacity-40 cursor-pointer">
                  <span className="aspect-square w-full flex items-center justify-center"><Plus className="size-6" /></span>
                  <span className="min-h-11" aria-hidden />
                </button>
              );
            })}
          </div>
        </section>

        <div className="grid gap-5 md:grid-cols-2 items-start">
          <section className="min-w-0 bg-surface-card border border-border rounded-2xl p-4 sm:p-5 space-y-4">
            <h3 className="text-sm font-bold text-text flex items-center gap-2">
              <span className="rounded-full p-2 bg-accent/10 text-accent"><AudioLines className="size-4" aria-hidden /></span>
              Voice prompt
            </h3>
            {!audioPromptKey && !showAudioRecorder && !uploadingAudio && (
              <>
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
              <div className="p-3.5 sm:p-4 rounded-xl border border-border bg-surface flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-4">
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

          <section className="min-w-0 bg-surface-card border border-border rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-text flex items-center gap-2">
                <span className="rounded-full p-2 bg-accent/10 text-accent"><MessageSquareText className="size-4" aria-hidden /></span>
                Written Prompts
              </h3>
              <span className="text-xs text-text-secondary tabular-nums">{promptsList.length} of {PROMPT_PRESETS.length}</span>
            </div>
            {promptsList.length > 0 && (
              <div className="space-y-2.5">
                {promptsList.map((p, index) => (
                  <div
                    key={p.promptId}
                    className="p-3 rounded-xl border border-border bg-surface flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-bold text-accent">
                          {p.promptId}
                        </span>
                        <ModerationBadge
                          status={fieldStatus['prompt:' + p.promptId] || fieldStatus['prompt:' + index]}
                          showLabel
                        />
                      </div>
                      <p className="text-sm text-text leading-relaxed whitespace-pre-wrap">
                        {p.answer}
                      </p>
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
                  {availablePrompts.map((preset) => <option key={preset} value={preset}>{preset}</option>)}
                </select>
                <textarea
                  aria-label="Your answer"
                  value={newPromptAnswer}
                  maxLength={500}
                  rows={3}
                  onChange={(event) => setNewPromptAnswer(event.target.value)}
                  placeholder="Add a detail someone could ask you about."
                  className="field-input block min-w-0 rounded-xl resize-y focus:placeholder-transparent"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-text-secondary tabular-nums">{newPromptAnswer.length}/500</span>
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

        <section className="bg-surface-card border border-border rounded-2xl p-4 sm:p-6 space-y-8">
          <div className="grid lg:grid-cols-2 gap-8">
            <section className="space-y-5 min-w-0">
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
                      onSelect={({ label }) => setBasic((prev) => ({ ...prev, [key]: label }))}
                      onClear={() => setBasic((prev) => ({ ...prev, [key]: '' }))}
                    />
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-5 min-w-0">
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
                <Field label="Relationship Goal">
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
              <label className="text-[9px] uppercase tracking-[0.25em] font-black opacity-40 block">
                Languages You Speak ({selectedLanguages.length} selected)
              </label>
              <div className="flex flex-wrap gap-2">
                {LANGUAGE_PRESETS.map((lang) => {
                  const active = selectedLanguages.includes(lang.value);
                  return (
                    <button
                      key={lang.value}
                      type="button"
                      onClick={() => toggleLanguage(lang.value)}
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT)}
                      className={`py-1.5 px-3 text-[10px] font-bold rounded-full border transition-all ${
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

            <div className="space-y-2">
              <label className="text-[9px] uppercase tracking-[0.25em] font-black opacity-40 block">
                Interests & Passions ({selectedInterests.length} selected)
              </label>
              <div className="flex flex-wrap gap-2">
                {INTEREST_PRESETS.map((interest) => {
                  const active = selectedInterests.includes(interest);
                  return (
                    <button
                      key={interest}
                      type="button"
                      onClick={() => toggleInterest(interest)}
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT)}
                      className={`py-1.5 px-3 text-[10px] font-bold rounded-full border transition-all ${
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
        </section>

        <section className="bg-surface-card border border-border rounded-2xl p-6 space-y-3" aria-labelledby="birth-time-place-title">
          <h3
            id="birth-time-place-title"
            className="text-sm font-bold text-text flex items-center gap-2"
          >
            <MapPin className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" /> Birth time and place
          </h3>
          <BirthTimePlaceFields value={birthTimePlace} onChange={setBirthTimePlace} surface="profile"
            onResolving={setResolvingBirthplace} />
        </section>

        <div className="flex justify-end pt-1">
          <button
            onClick={handleSaveMatchingDetails}
            disabled={photoBusy || Boolean(retry) || resolvingBirthplace || showAudioRecorder}
            {...trackProps(UiElement.PROFILE_EDIT_SAVE)}
            className="w-full sm:w-auto px-8 py-3 bg-accent text-bg text-sm font-semibold rounded-xl hover:opacity-90 shadow-sm transition-all disabled:opacity-40 cursor-pointer"
          >
            {savingProfile ? 'Saving Changes…' : 'Save Changes'}
          </button>
        </div>
      </div>

      <ProfilePreviewModal
        isOpen={showFullPreview}
        onClose={closePreview}
        profileData={previewProfileData}
      />
      </>
      )}
    </motion.div>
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
