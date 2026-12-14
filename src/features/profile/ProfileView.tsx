import React, {
  useEffect,
  useState,
  useRef,
  type ReactNode,
  type ChangeEvent,
} from 'react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { motion } from 'motion/react';
import {
  CheckCircle2,
  Plus,
  Trash2,
  Image as ImageIcon,
  Volume2,
  Play,
  Pause,
  Mic,
  Briefcase,
  GraduationCap,
  MapPin,
  Sparkles,
  Check,
  Eye,
  Heart,
  User,
} from 'lucide-react';
import { SubscriptionTier, type UserProfile } from '../../types';
import { ProfileApi } from '../../api/profile';
import { ChatProfileCard } from './ChatProfileCard';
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
import { MediaImage } from '../../components/common/MediaImage';
import { pictureTransformStyle } from '../../utils/photo-transform';
import { useMediaSrc } from '../../utils/media-url';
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
  const matchingMode = useMatchingMode(async () => {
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

  // Keep the local photo grid in sync with the authoritative store
  useEffect(() => {
    const next =
      user.pictures && user.pictures.length > 0 ? user.pictures : user.photos || [];
    setPhotos(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.pictures]);

  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [showAudioRecorder, setShowAudioRecorder] = useState(false);
  const [showFullPreview, setShowFullPreview] = useState(false);
  const [isHoveringAvatar, setIsHoveringAvatar] = useState(false);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [photos, setPhotos] = useState<string[]>(
    user.pictures && user.pictures.length > 0
      ? user.pictures
      : user.photos && user.photos.length > 0
      ? user.photos
      : []
  );
  const ownStillPhotos = photos.filter((p) => !/\.(mp4|mov|webm|m4v)$/i.test(p));
  const { open: openOwnPhotoAt, lightbox: ownPhotoLightbox } = usePhotoLightbox({
    photos: ownStillPhotos,
    ownerName: user.displayName || user.name || 'Your profile',
  });
  const openOwnPhoto = (gridIndex: number) => {
    const i = ownStillPhotos.indexOf(photos[gridIndex]);
    if (i >= 0) openOwnPhotoAt(i);
  };

  const [audioPromptKey, setAudioPromptKey] = useState<string>(user.audioPrompt || '');
  // Resolve the private audio-prompt object key to a presigned URL for playback.
  const resolvedAudioSrc = useMediaSrc(audioPromptKey);

  // Check if voice note or any media/text field is currently under review
  const isAudioPending =
    uploadingAudio ||
    fieldStatus.audioPrompt === 'PENDING' ||
    fieldStatus.audioPrompt?.includes('PENDING') ||
    Boolean(audioPromptKey && (fieldStatus[audioPromptKey] === 'PENDING' || fieldStatus[audioPromptKey]?.includes('PENDING'))) ||
    Boolean(user.audioPrompt && (fieldStatus[user.audioPrompt] === 'PENDING' || fieldStatus[user.audioPrompt]?.includes('PENDING')));

  const isAudioRejected =
    fieldStatus.audioPrompt === 'REJECTED' ||
    Boolean(audioPromptKey && fieldStatus[audioPromptKey] === 'REJECTED') ||
    Boolean(user.audioPrompt && fieldStatus[user.audioPrompt] === 'REJECTED');

  // Compute effective overall profile moderation status so the main badge depicts when
  // voice note (or other items) are under review or pending moderation.
  const effectiveModerationStatus = (() => {
    if (isAudioPending) {
      return user.moderationStatus && user.moderationStatus.includes('PENDING')
        ? user.moderationStatus
        : 'PENDING_MEDIA';
    }
    if (isAudioRejected && (!user.moderationStatus || user.moderationStatus === 'APPROVED')) {
      return 'REJECTED';
    }
    const hasAnyPendingField = Object.values(fieldStatus).some(
      (s) => typeof s === 'string' && (s === 'PENDING' || s.includes('PENDING'))
    );
    if (hasAnyPendingField && (!user.moderationStatus || user.moderationStatus === 'APPROVED')) {
      return 'PENDING_REVIEW';
    }
    return user.moderationStatus;
  })();
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string>('');
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const initialUserLoadedRef = useRef(false);
  const lastUserIdRef = useRef(user.id);

  const [promptsList, setPromptsList] = useState<Array<{ promptId: string; answer: string }>>(
    (user.prompts as any) || []
  );
  const [newPromptId, setNewPromptId] = useState(PROMPT_PRESETS[0]);
  const [newPromptAnswer, setNewPromptAnswer] = useState('');

  const [gender, setGender] = useState(user.gender || 'MALE');
  const [interestedInGenders, setInterestedInGenders] = useState<string[]>(
    user.interestedIn && user.interestedIn.length > 0 ? user.interestedIn : ['FEMALE']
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

  const [optional, setOptional] = useState({
    relationshipType: user.relationshipType || 'MONOGAMOUS',
    wantsKids: user.wantsKids || 'OPEN',
    smoking: user.smokingStatus || 'NEVER',
    drinking: user.drinkingStatus || 'SOCIALLY',
    religion: user.religion || 'SPIRITUAL',
    starSign: user.starSign || 'LEO',
  });

  const [selectedInterests, setSelectedInterests] = useState<string[]>(
    user.interests && user.interests.length > 0
      ? user.interests.map((i) => {
          for (const [k, v] of Object.entries(INTEREST_ENUM_MAP)) {
            if (v === i) return k;
          }
          return i;
        })
      : ['Travel', 'Fitness', 'Coffee']
  );

  const [selectedLanguages, setSelectedLanguages] = useState<string[]>(
    user.languages && user.languages.length > 0 ? user.languages : ['ENGLISH']
  );

  // Optional birth time and place: matching-profile only (owner only, erased with it).
  const [birthTimePlace, setBirthTimePlace] = useState<BirthTimePlace>(
    fromApiBirthTimePlace(user.birthTimePlace)
  );

  useEffect(() => {
    if (!user) return;
    if (!initialUserLoadedRef.current || user.id !== lastUserIdRef.current) {
      initialUserLoadedRef.current = true;
      lastUserIdRef.current = user.id;

      setPhotos(
        user.pictures && user.pictures.length > 0
          ? user.pictures
          : user.photos && user.photos.length > 0
          ? user.photos
          : []
      );
      setAudioPromptKey(user.audioPrompt || '');
      setPromptsList((user.prompts as any) || []);
      setGender(user.gender || 'MALE');
      setInterestedInGenders(
        user.interestedIn && user.interestedIn.length > 0 ? user.interestedIn : ['FEMALE']
      );

      setBasic({
        bio: user.bio || '',
        work: user.work || '',
        education: user.education || '',
        hometown: user.hometown || '',
        currentLocation: user.currentLocation || '',
        height: user.height ? String(user.height) : '',
      });

      setOptional({
        relationshipType: user.relationshipType || 'MONOGAMOUS',
        wantsKids: user.wantsKids || 'OPEN',
        smoking: user.smokingStatus || 'NEVER',
        drinking: user.drinkingStatus || 'SOCIALLY',
        religion: user.religion || 'SPIRITUAL',
        starSign: user.starSign || 'LEO',
      });

      if (user.interests && user.interests.length > 0) {
        setSelectedInterests(
          user.interests.map((i) => {
            for (const [k, v] of Object.entries(INTEREST_ENUM_MAP)) {
              if (v === i) return k;
            }
            return i;
          })
        );
      }

      if (user.languages && user.languages.length > 0) {
        setSelectedLanguages(user.languages);
      }

      setBirthTimePlace(fromApiBirthTimePlace(user.birthTimePlace));
    }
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
    if (!newPromptAnswer.trim()) {
      showToast('Please enter an answer for your prompt.', 'error');
      return;
    }
    setPromptsList((prev) => [
      ...prev.filter((p) => p.promptId !== newPromptId),
      { promptId: newPromptId, answer: newPromptAnswer.trim() },
    ]);
    setNewPromptAnswer('');
    showToast('Prompt added!', 'success');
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
      const latest = useAppStore.getState().currentUser ?? user;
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
      showToast('Matching is on. Discover is ready for you.', 'success');
    } else {
      setEnableMessage(result.message);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingPhoto(true);
    try {
      const key = await ProfileApi.uploadMedia(file, 'MATCHING');

      const updatedPhotos = [...photos, key];
      setPhotos(updatedPhotos);
      await saveMatching({ pictures: updatedPhotos });
      if (user) {
        // New media triggers asynchronous moderation server-side. Reflect that honestly rather than
        // showing an approved (or stale) badge: mark the new key PENDING and escalate the overall
        // status. The real per-field verdict replaces this on the next profile fetch.
        const nextFieldStatus = { ...(user.fieldModerationStatus || {}), [key]: 'PENDING' };
        setCurrentUser({
          ...user,
          pictures: updatedPhotos,
          photos: updatedPhotos,
          fieldModerationStatus: nextFieldStatus,
          moderationStatus: 'PENDING_MEDIA',
        });
      }
      showToast('Photo uploaded — screening for safety…', 'success');
    } catch (err: any) {
      console.error('Photo upload error:', err);
      showToast(err?.message || 'Failed to upload photo.', 'error');
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemovePhoto = async (index: number) => {
    const updatedPhotos = photos.filter((_, i) => i !== index);
    setPhotos(updatedPhotos);
    try {
      await saveMatching({ pictures: updatedPhotos });
      if (user) {
        setCurrentUser({ ...useAppStore.getState().currentUser ?? user, pictures: updatedPhotos, photos: updatedPhotos });
      }
      showToast('Photo removed.', 'success');
    } catch {
      showToast('Could not remove photo.', 'error');
    }
  };

  const handleAudioBlobUpload = async (file: Blob) => {
    setUploadingAudio(true);
    try {
      const localUrl = URL.createObjectURL(file);
      setAudioPreviewUrl(localUrl);

      const key = await ProfileApi.uploadMedia(file, 'MATCHING');

      setAudioPromptKey(key);
      await saveMatching({ audioPrompt: key });
      if (user) {
        // New media triggers asynchronous moderation server-side. Reflect that honestly rather than
        // showing an approved (or stale) badge: mark the new key PENDING and escalate the overall
        // status. The real per-field verdict replaces this on the next profile fetch.
        const nextFieldStatus = {
          ...(user.fieldModerationStatus || {}),
          [key]: 'PENDING',
          audioPrompt: 'PENDING',
        };
        setCurrentUser({
          ...user,
          audioPrompt: key,
          fieldModerationStatus: nextFieldStatus,
          moderationStatus: 'PENDING_MEDIA',
        });
      }
      showToast('Voice note uploaded — screening for safety…', 'success');
    } catch (err: any) {
      console.error('Audio upload error:', err);
      showToast(err?.message || 'Failed to upload voice note.', 'error');
    } finally {
      setUploadingAudio(false);
      setShowAudioRecorder(false);
    }
  };

  const handleRemoveAudio = async () => {
    const oldKey = audioPromptKey || user.audioPrompt;
    setAudioPromptKey('');
    setAudioPreviewUrl('');
    try {
      // Send an explicit empty string (NOT undefined). The profile update is a null-coalescing
      // merge server-side: an omitted/undefined field means "keep existing", so `undefined` here
      // would silently NOT delete the voice note. A blank string is the backend's "clear" signal —
      // it drops the audioPrompt attribute and deletes the S3 object as an orphan.
      await saveMatching({ audioPrompt: '' });
      if (user) {
        const nextFieldStatus = { ...(user.fieldModerationStatus || {}) };
        delete nextFieldStatus.audioPrompt;
        if (oldKey) delete nextFieldStatus[oldKey];
        setCurrentUser({
          ...user,
          audioPrompt: undefined,
          fieldModerationStatus: nextFieldStatus,
        });
      }
      showToast('Voice note removed.', 'success');
    } catch {
      showToast('Could not remove voice note.', 'error');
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
      audioRef.current.play();
      setIsPlayingAudio(true);
    }
  };

  const setPrimaryPhoto = (index: number) => {
    if (index === 0 || index >= photos.length) return;
    const updatedPhotos = [...photos];
    const [selected] = updatedPhotos.splice(index, 1);
    updatedPhotos.unshift(selected);
    setPhotos(updatedPhotos);
    saveMatching({ pictures: updatedPhotos }).catch(() => {});
    if (user) {
      setCurrentUser({ ...user, pictures: updatedPhotos, photos: updatedPhotos });
    }
  };

  const handleSaveMatchingDetails = async () => {
    setSavingProfile(true);

    const finalInterests = selectedInterests.map(
      (i) => INTEREST_ENUM_MAP[i] || i.toUpperCase().replace(/[\s&-]+/g, '_')
    );
    const finalLanguages = selectedLanguages.map((l) => l.toUpperCase().replace(/[\s&-]+/g, '_'));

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
      gender: gender || 'MALE',
      interestedIn: interestedInGenders.length > 0 ? interestedInGenders : ['FEMALE'],
      pictures: photos,
      // Send the actual key, or an explicit blank string to CLEAR it. `|| undefined` would omit the
      // field and the null-coalescing merge would keep a previously-removed voice note (see
      // handleRemoveAudio) — a blank string is the backend's "delete this" signal.
      audioPrompt: audioPromptKey,
      prompts: promptsList.length > 0 ? promptsList : undefined,
      work: trimmedWork || undefined,
      education: trimmedEducation || undefined,
      hometown: trimmedHometown || undefined,
      currentLocation: trimmedLocation || undefined,
      height: numberOrUndefined(basic.height),
      relationshipType: optional.relationshipType || undefined,
      wantsKids: optional.wantsKids || undefined,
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
        nextFieldStatus[key] = 'PENDING';
        anyTextChanged = true;
      }
    };

    checkFieldChanged('bio', trimmedBio, user?.bio);
    checkFieldChanged('work', trimmedWork, user?.work);
    checkFieldChanged('education', trimmedEducation, user?.education);
    checkFieldChanged('hometown', trimmedHometown, user?.hometown);
    checkFieldChanged('currentLocation', trimmedLocation, user?.currentLocation);

    const oldPromptsJson = JSON.stringify(user?.prompts || []);
    const newPromptsJson = JSON.stringify(promptsList || []);
    if (oldPromptsJson !== newPromptsJson) {
      promptsList.forEach((p, idx) => {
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

    // --- Optimistic UI update: update the store and show success IMMEDIATELY ---
    // The user sees "Under Review" badges and the success toast right away, without
    // waiting for the network round-trip to complete.
    if (user) {
      setCurrentUser({
        ...user,
        bio: trimmedBio,
        gender,
        interestedIn: interestedInGenders,
        pictures: photos,
        photos,
        audioPrompt: audioPromptKey,
        prompts: promptsList,
        work: trimmedWork || undefined,
        education: trimmedEducation || undefined,
        hometown: trimmedHometown || undefined,
        currentLocation: trimmedLocation || undefined,
        height: numberOrUndefined(basic.height),
        relationshipType: optional.relationshipType,
        wantsKids: optional.wantsKids,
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
    }

    showToast('Profile updated successfully!', 'success');
    setSavingProfile(false);

    // --- Fire matching profile save in the background (non-blocking) ---
    saveMatching(profilePayload)
      .then(() => void onSaved?.())
      .catch((err) => {
        console.error('Profile save failed:', err);
        if (errorCode(err) === 'MATCHING_ERASING') return;
        // A birth time/place the server rejects says which part (400, "birthTimePlace.…").
        const message = errorMessage(err, '');
        showToast(
          message.startsWith('birthTimePlace.') ? message : 'Profile save failed — please try again.',
          'error'
        );
      });
  };

  const primaryPhoto = photos[0];

  const previewProfileData: DiscoveryProfileData = {
    id: user.id,
    name: user.displayName || user.name || 'Anonymous',
    displayName: user.displayName || user.name || 'Anonymous',
    age: displayAge || 25,
    bio: basic.bio || user.bio || '',
    work: basic.work || user.work || '',
    education: basic.education || user.education || '',
    hometown: basic.hometown || user.hometown || '',
    currentLocation: basic.currentLocation || user.currentLocation || '',
    location: basic.currentLocation || basic.hometown || 'Nearby',
    verified: Boolean(user.verified),
    photos: photos.length > 0 ? photos : user.photos || [],
    pictures: photos.length > 0 ? photos : user.pictures || [],
    audioPrompt: audioPromptKey || user.audioPrompt,
    prompts: promptsList,
    interests: selectedInterests,
    languages: selectedLanguages,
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
        <ChatProfileCard user={user} onSaved={onSaved} />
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
                  <MediaImage
                    src={primaryPhoto}
                    style={pictureTransformStyle(user.pictureTransforms?.[primaryPhoto])}
                    alt={user.displayName}
                    className="w-full h-full object-cover"
                  />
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
        <section className="bg-surface-card border border-border rounded-2xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-text flex items-center gap-2">
                <ImageIcon className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" />
                Photos ({photos.length}/6)
              </h3>
              <p className="text-xs text-text-secondary mt-0.5">Choose clear photos that represent you best.</p>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingPhoto || photos.length >= 6}
              {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
              className="py-2 px-3.5 bg-accent text-bg text-xs font-semibold rounded-xl hover:opacity-90 transition-opacity flex items-center gap-1.5 disabled:opacity-40 cursor-pointer shrink-0 whitespace-nowrap"
            >
              {uploadingPhoto ? <LoadingSpinner /> : <Plus className={ICON_SECTION.section.actionIcon} />} Add photo
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {photos.map((photo, index) => (
              <div
                key={index}
                className="relative aspect-square rounded-xl overflow-hidden bg-surface border border-border group"
              >
                <button
                  type="button"
                  onClick={() => openOwnPhoto(index)}
                  aria-label={`View photo ${index + 1} full screen`}
                  {...trackProps(UiElement.PROFILE_PHOTO_OPEN, { index })}
                  className="block w-full h-full cursor-zoom-in focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <MediaImage
                    src={photo}
                    style={pictureTransformStyle(user.pictureTransforms?.[photo])}
                    alt={`Photo ${index + 1}`}
                    className="w-full h-full object-cover"
                  />
                </button>
                <PhotoStatsBadge stats={photoStats[photo]} />
                <ModerationBadge
                  status={fieldStatus[photo]}
                  className="absolute top-2 left-2 z-10 shadow"
                />
                <button
                  type="button"
                  onClick={() => handleRemovePhoto(index)}
                  {...trackProps(UiElement.PROFILE_EDIT_PHOTO_REMOVE)}
                  className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/70 hover:bg-red-600 text-white opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 transition-all shadow z-10 cursor-pointer"
                  title="Remove Photo"
                >
                  <Trash2 className={ICON_SECTION.section.rowIcon} />
                </button>
                {index === 0 && (
                  <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded-full bg-accent text-bg text-[10px] font-bold shadow z-10 whitespace-nowrap">
                    Main photo
                  </div>
                )}
                {index > 0 && (
                  <button
                    type="button"
                    onClick={() => setPrimaryPhoto(index)}
                    {...trackProps(UiElement.PROFILE_EDIT_PHOTO_SET_PRIMARY)}
                    className="absolute bottom-2 left-2 px-2 py-0.5 rounded-full bg-black/75 hover:bg-accent hover:text-bg text-white text-[10px] font-semibold opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 transition-all shadow z-10 whitespace-nowrap cursor-pointer"
                  >
                    Set as main
                  </button>
                )}
              </div>
            ))}
            {photos.length < 6 && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
                className="aspect-square rounded-xl border-2 border-dashed border-border hover:border-accent flex flex-col items-center justify-center gap-2 cursor-pointer text-text-muted hover:text-accent p-4 text-center transition-colors bg-surface/50"
              >
                <Plus className="w-5 h-5" />
                <span className="text-xs font-semibold">Add Photo</span>
              </button>
            )}
          </div>
        </section>

        {/* Written Prompts & Voice Note Card */}
        <section className="bg-surface-card border border-border rounded-2xl p-6 space-y-6">
          <div className="space-y-4">
            <div>
              <h3 className="text-sm font-bold text-text flex items-center gap-2">
                <Sparkles className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" />
                Written Prompts ({promptsList.length})
              </h3>
              <p className="text-xs text-text-secondary mt-0.5">Share conversation starters people can reply to.</p>
            </div>

            {promptsList.length > 0 && (
              <div className="space-y-2.5">
                {promptsList.map((p, index) => (
                  <div
                    key={p.promptId}
                    className="p-4 rounded-xl border border-border bg-surface flex items-start justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold text-accent">
                          {p.promptId}
                        </span>
                        <ModerationBadge
                          status={fieldStatus['prompt:' + p.promptId] || fieldStatus['prompt:' + index]}
                          showLabel
                        />
                      </div>
                      <p className="text-sm text-text leading-relaxed">
                        &ldquo;{p.answer}&rdquo;
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => removePrompt(p.promptId)}
                      {...trackProps(UiElement.PROFILE_EDIT_PROMPT_REMOVE)}
                      className="text-text-muted hover:text-red-600 p-1.5 rounded-lg hover:bg-surface-hover transition-colors cursor-pointer"
                      title="Remove prompt"
                    >
                      <Trash2 className={ICON_SECTION.section.rowIcon} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="p-4 rounded-xl border border-border bg-surface/60 space-y-3">
              <label className="text-xs font-semibold text-text-secondary block">
                Add a Conversation Starter
              </label>
              <select
                value={newPromptId}
                onChange={(e) => {
                  trackUi(UiElement.SHARED_PROMPT_PRESET_SELECT, { context: Screen.PROFILE_EDIT });
                  setNewPromptId(e.target.value);
                }}
                className="field-input text-xs font-medium"
              >
                {PROMPT_PRESETS.map((preset) => (
                  <option key={preset} value={preset}>
                    {preset}
                  </option>
                ))}
              </select>
              <div className="flex gap-2">
                <input
                  value={newPromptAnswer}
                  onChange={(e) => setNewPromptAnswer(e.target.value)}
                  placeholder="Write your answer..."
                  className="field-input flex-1 min-w-0"
                />
                <button
                  type="button"
                  onClick={addPrompt}
                  {...trackProps(UiElement.PROFILE_EDIT_PROMPT_ADD)}
                  className="py-2 px-4 bg-accent text-bg text-xs font-semibold rounded-xl hover:opacity-90 transition-opacity cursor-pointer shrink-0"
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-border space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-text flex items-center gap-2">
                  <Mic className={`${ICON_SECTION.section.headingIcon} text-accent`} aria-hidden="true" />
                  Voice Note
                </h3>
                <p className="text-xs text-text-secondary mt-0.5">What you&apos;d like someone to hear in your voice.</p>
              </div>
              {!audioPromptKey && !showAudioRecorder && (
                <button
                  type="button"
                  onClick={() => setShowAudioRecorder(true)}
                  {...trackProps(UiElement.PROFILE_EDIT_VOICE_ADD)}
                  className="py-2 px-3.5 rounded-xl border border-border hover:bg-surface-hover text-xs font-semibold text-text transition-colors flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Mic className={ICON_SECTION.section.actionIcon} /> Record voice note
                </button>
              )}
            </div>

            {showAudioRecorder && (
              <AudioRecorder
                onSave={handleAudioBlobUpload}
                onCancel={() => setShowAudioRecorder(false)}
              />
            )}

            {uploadingAudio && (
              <div className="flex items-center gap-2 text-xs font-medium text-text-muted p-4 rounded-xl bg-surface border border-border">
                <LoadingSpinner /> Uploading voice note...
              </div>
            )}

            {audioPromptKey && !uploadingAudio && (
              <div className="p-3.5 sm:p-4 rounded-xl border border-border bg-surface flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-4">
                <div className="flex items-center gap-3 sm:gap-4 flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={togglePlayAudio}
                    {...trackProps(UiElement.PROFILE_VOICE_PLAY, { value: isPlayingAudio ? 'pause' : 'play' })}
                    className="w-10 h-10 rounded-full bg-accent text-bg flex items-center justify-center shadow hover:bg-accent/90 shrink-0 cursor-pointer"
                  >
                    {isPlayingAudio ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-1" />}
                  </button>
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-accent flex items-center gap-1.5">
                        <Volume2 className="w-3.5 h-3.5" /> Voice Note
                        <ModerationBadge
                          status={
                            uploadingAudio
                              ? 'PENDING'
                              : fieldStatus.audioPrompt ||
                                (audioPromptKey ? fieldStatus[audioPromptKey] : undefined) ||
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
                  onClick={handleRemoveAudio}
                  {...trackProps(UiElement.PROFILE_EDIT_VOICE_REMOVE)}
                  className="text-text-muted hover:text-red-600 p-2 rounded-lg hover:bg-surface-hover shrink-0 cursor-pointer"
                  title="Remove Voice Note"
                >
                  <Trash2 className={ICON_SECTION.section.rowIcon} />
                </button>
                <audio
                  ref={audioRef}
                  src={audioPreviewUrl || resolvedAudioSrc}
                  onTimeUpdate={handleAudioTimeUpdate}
                  onLoadedMetadata={handleAudioLoadedMetadata}
                  onEnded={() => { setIsPlayingAudio(false); setPlaybackProgress(0); }}
                  className="hidden"
                />
              </div>
            )}
          </div>
        </section>

        {/* Basics & Lifestyle Card (no discovery/match preferences here) */}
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Age">
                  <div className="field-input opacity-80" aria-readonly>
                    {displayAge ?? '—'}
                  </div>
                </Field>
                <Field label="Height (cm)">
                  <input
                    value={basic.height}
                    type="number"
                    placeholder="e.g. 178"
                    onChange={(e) => setBasic((prev) => ({ ...prev, height: e.target.value }))}
                    className="field-input min-w-0"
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
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT, { targetId: g.value })}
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
                        {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT, { targetId: g.value })}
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
                  placeholder="A glimpse into what makes you, you..."
                  className="field-input min-h-24 resize-none"
                />
              </Field>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field
                  label="Work / Job"
                  badge={<ModerationBadge status={fieldStatus.work || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
                >
                  <input
                    value={basic.work}
                    onChange={(e) => setBasic((prev) => ({ ...prev, work: e.target.value }))}
                    placeholder="e.g. Architect, Founder"
                    className="field-input min-w-0"
                  />
                </Field>
                <Field
                  label="Education"
                  badge={<ModerationBadge status={fieldStatus.education || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
                >
                  <input
                    value={basic.education}
                    onChange={(e) => setBasic((prev) => ({ ...prev, education: e.target.value }))}
                    placeholder="e.g. Pratt Institute"
                    className="field-input min-w-0"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field
                  label="Hometown"
                  badge={<ModerationBadge status={fieldStatus.hometown || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
                >
                  <input
                    value={basic.hometown}
                    onChange={(e) => setBasic((prev) => ({ ...prev, hometown: e.target.value }))}
                    placeholder="e.g. Mumbai, New York"
                    className="field-input min-w-0"
                  />
                </Field>
                <Field
                  label="Current Location"
                  badge={<ModerationBadge status={fieldStatus.currentLocation || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
                >
                  <input
                    value={basic.currentLocation}
                    onChange={(e) => setBasic((prev) => ({ ...prev, currentLocation: e.target.value }))}
                    placeholder="e.g. Bandra West, Mumbai"
                    className="field-input min-w-0"
                  />
                </Field>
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Relationship Goal">
                  <select
                    value={optional.relationshipType}
                    onChange={(e) =>
                      setOptional((prev) => ({ ...prev, relationshipType: e.target.value }))
                    }
                    className="field-input min-w-0"
                  >
                  {RELATIONSHIP_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Kids / Family Plans">
                <select
                  value={optional.wantsKids}
                  onChange={(e) => setOptional((prev) => ({ ...prev, wantsKids: e.target.value }))}
                  className="field-input min-w-0"
                >
                  {WANTS_KIDS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Smoking">
                <select
                  value={optional.smoking}
                  onChange={(e) => setOptional((prev) => ({ ...prev, smoking: e.target.value }))}
                  className="field-input min-w-0"
                >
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
                  className="field-input min-w-0"
                >
                  {DRINKING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Religion / Philosophy">
                <select
                  value={optional.religion}
                  onChange={(e) => setOptional((prev) => ({ ...prev, religion: e.target.value }))}
                  className="field-input min-w-0"
                >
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
                  className="field-input min-w-0"
                >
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
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT, { targetId: lang.value })}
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
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT, { targetId: interest })}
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
          <BirthTimePlaceFields value={birthTimePlace} onChange={setBirthTimePlace} surface="profile" />
        </section>

        <div className="flex justify-end pt-1">
          <button
            onClick={handleSaveMatchingDetails}
            disabled={savingProfile}
            {...trackProps(UiElement.PROFILE_EDIT_SAVE)}
            className="w-full sm:w-auto px-8 py-3 bg-accent text-bg text-sm font-semibold rounded-xl hover:opacity-90 shadow-sm transition-all disabled:opacity-40 cursor-pointer"
          >
            {savingProfile ? 'Saving Changes…' : 'Save Changes'}
          </button>
        </div>
      </div>

      <ProfilePreviewModal
        isOpen={showFullPreview}
        onClose={() => setShowFullPreview(false)}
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
          {busy && <p className="text-xs text-text-secondary">Turning on…</p>}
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
