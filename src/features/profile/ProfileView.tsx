import React, {
  useEffect,
  useState,
  useRef,
  type ReactNode,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { motion } from 'motion/react';
import {
  CheckCircle2,
  SlidersHorizontal,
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
  HelpCircle,
  Heart,
} from 'lucide-react';
import type { UserProfile } from '../../types';
import { SubscriptionTier } from '../../types';
import { ProfileApi } from '../../api/profile';
import { ChatProfileCard } from './ChatProfileCard';
import { ChatIntroStoriesDialog } from '../../components/chat/ChatOverlays';
import { ICON_SECTION } from '../../lib/icon-tokens';
import {
  InviteFriendCard,
  MembershipSummaryCard,
  ProfileMrOneHookTabCard,
  WalletTilesCard,
} from './ProfileHubCards';
import {
  BirthTimePlaceFields,
  birthTimePlaceUpdate,
  fromApiBirthTimePlace,
  type BirthTimePlace,
} from '../../components/onboarding/BirthTimePlaceFields';
import { ProfileAccountRows } from './ProfileAccountRows';
import { isMatchingOn } from '../../lib/app-mode';
import { errorCode, errorMessage } from '../../lib/api-errors';
import { MATCHING_COPY, draftNotice, gapCopy, useMatchingMode } from '../settings/matching-mode';
import { LockIcon, UpgradeDialog } from '../../components/common/LockedFeature';
import { SuggestionsSection } from './CurrentSuggestionCard';
import { TraditionsSection } from './TraditionsSection';
import { isPaidSubscriptionTier, subscriptionTierDisplayName as tierName } from 'onehook-api-client/membership';
import { usePreferences } from '../../hooks/use-api';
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
  onOpenMrOneHookChat,
  onNavigateToDiscovery,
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
  /** Open the Mr.OneHook conversation in the Chat tab. */
  onOpenMrOneHookChat?: () => void;
  /** Navigate to Discover when triggered from walkthrough story controls. */
  onNavigateToDiscovery?: () => void;
}) {
  const { userState, setCurrentUser } = useAppStore();
  const matchingOn = isMatchingOn(userState);
  const erasing = userState?.matching.status === 'ERASING';
  const hasMatchingProfile = Boolean(user.matchingStatus);
  const [building, setBuilding] = useState(Boolean(openMatchingBuilder));
  const showEditor = !erasing && (hasMatchingProfile || building);
  const matchingSectionRef = useRef<HTMLDivElement | null>(null);
  const [hubTab, setHubTab] = useState<'general' | 'profile' | 'ai'>('profile');
  const [chatTourOpen, setChatTourOpen] = useState(false);
  const tabRefs = useRef<Record<'general' | 'profile' | 'ai', HTMLButtonElement | null>>({
    general: null,
    profile: null,
    ai: null,
  });
  const handleHubTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, current: 'general' | 'profile' | 'ai') => {
    const order: ('general' | 'profile' | 'ai')[] = ['general', 'profile', 'ai'];
    const idx = order.indexOf(current);
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % order.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + order.length) % order.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = order.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const next = order[nextIdx];
    setHubTab(next);
    tabRefs.current[next]?.focus();
  };
  // The matching profile builder: the same entry the Matching tab, the profile row and Settings use.
  const showMatchingBuilder = () => {
    setHubTab('profile');
    setBuilding(true);
    requestAnimationFrame(() => matchingSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  useEffect(() => {
    if (!openMatchingBuilder) return;
    setHubTab('profile');
    showMatchingBuilder();
    onMatchingBuilderOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openMatchingBuilder]);
  const matchingMode = useMatchingMode(async () => {
    await onSaved?.();
  });
  const [enableMessage, setEnableMessage] = useState<string | null>(null);
  const tierLabel = userState?.subscriptionTier
    ? subscriptionTierDisplayName(userState.subscriptionTier)
    : '—';
  const { showToast } = useToast();
  // Preferences are a Matching route: loaded only while matching is ON.
  const { prefs, save: savePreferences } = usePreferences(user.id, matchingOn);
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
    user.interestedIn && user.interestedIn.length > 0
      ? user.interestedIn
      : prefs?.interestedInGenders && prefs.interestedInGenders.length > 0
      ? prefs.interestedInGenders
      : ['FEMALE']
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
    maxDistanceKm: String(prefs?.maxDistanceKm || '50'),
    minAge: String(prefs?.minAge || '18'),
    maxAge: String(prefs?.maxAge || '40'),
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
        user.interestedIn && user.interestedIn.length > 0
          ? user.interestedIn
          : prefs?.interestedInGenders && prefs.interestedInGenders.length > 0
          ? prefs.interestedInGenders
          : ['FEMALE']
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
        maxDistanceKm: String(prefs?.maxDistanceKm || '50'),
        minAge: String(prefs?.minAge || '18'),
        maxAge: String(prefs?.maxAge || '40'),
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
  }, [prefs, user]);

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

    // --- Fire API calls in the background (non-blocking) ---
    // Profile upsert and preferences save run asynchronously. Failures are logged
    // and surfaced via a toast but do NOT block the UI or revert form state.
    const targetPrefs = {
      maxDistanceKm: numberOrUndefined(optional.maxDistanceKm),
      minAge: numberOrUndefined(optional.minAge),
      maxAge: numberOrUndefined(optional.maxAge),
      interestedInGenders: interestedInGenders,
    };

    const prefsChanged =
      matchingOn &&
      (targetPrefs.maxDistanceKm !== prefs?.maxDistanceKm ||
      targetPrefs.minAge !== prefs?.minAge ||
      targetPrefs.maxAge !== prefs?.maxAge ||
      JSON.stringify(targetPrefs.interestedInGenders) !== JSON.stringify(prefs?.interestedInGenders));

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

    if (prefsChanged) {
      savePreferences(targetPrefs).catch((prefErr) => {
        console.warn('Preferences save failed:', prefErr);
      });
    }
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
      className="max-w-4xl mx-auto space-y-12 pb-24"
    >
      <div className="bg-surface-card text-text">
        <ChatProfileCard user={user} onSaved={onSaved} />
      </div>

      {/* Segmented Hub Tablist (mirrors iOS Profile General | Profile | Mr.OneHook) */}
      <div
        role="tablist"
        aria-label="Profile sections"
        className="flex items-center border-b border-border overflow-x-auto"
      >
        {(
          [
            { id: 'general', label: 'General' },
            { id: 'profile', label: 'Profile' },
            { id: 'ai', label: 'Mr.OneHook' },
          ] as const
        ).map((tab) => {
          const selected = hubTab === tab.id;
          return (
            /* TODO(telemetry-parity): promote profile.tab_select to include "web" in telemetry catalog */
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              type="button"
              role="tab"
              id={`profile-hub-tab-${tab.id}`}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setHubTab(tab.id)}
              onKeyDown={(e) => handleHubTabKeyDown(e, tab.id)}
              data-track-exempt="disabled: pending telemetry web parity enablement for profile.tab_select"
              className={`flex-none px-5 py-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                selected
                  ? 'border-accent text-accent'
                  : 'border-transparent text-text-secondary hover:text-text'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* General hub panel: Wallet tiles, Membership summary/compare, Invite, How OneHook works */}
      <div
        role="tabpanel"
        id="profile-hub-panel-general"
        aria-labelledby="profile-hub-tab-general"
        hidden={hubTab !== 'general'}
      >
        <div className="space-y-6">
          {/* Matching off: no membership section (plans, Boosts, Roses and archives belong to matching,
              and turning it off deletes archives). Invites and the way to turn matching on remain. */}
          {matchingOn && <WalletTilesCard />}
          {matchingOn && <MembershipSummaryCard />}
          <InviteFriendCard userId={user.id} inviterName={user.displayName || user.name || ""} />
          {!matchingOn && (
            <div className="bg-surface-card border border-border rounded-2xl p-5 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Heart className={`${ICON_SECTION.section.headingIcon} text-green-600`} aria-hidden="true" />
                <div>
                  <div className="text-sm font-semibold text-text">Turn on matching</div>
                  <p className="text-xs text-text-secondary mt-0.5">
                    {erasing ? 'Being turned off' : 'Build a matching profile'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={erasing}
                onClick={showMatchingBuilder}
                data-track-exempt="duplicate: same entry as the Profile tab's Turn on matching row"
                className="px-4 py-2 border border-border rounded-xl text-xs font-semibold text-text hover:bg-surface-hover shrink-0 disabled:opacity-50"
              >
                Turn on
              </button>
            </div>
          )}
          <div className="bg-surface-card border border-border rounded-2xl p-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <HelpCircle className={`${ICON_SECTION.section.headingIcon} text-accent`} />
              <div>
                <div className="text-sm font-semibold text-text">How OneHook works</div>
                <p className="text-xs text-text-secondary mt-0.5">
                  Revisit the walkthrough on one connection at a time, encryption, and requests.
                </p>
              </div>
            </div>
            {/* TODO(telemetry-parity): promote profile.chat_tour_open to include "web" in telemetry catalog */}
            <button
              type="button"
              onClick={() => setChatTourOpen(true)}
              data-track-exempt="disabled: pending telemetry web parity enablement for profile.chat_tour_open"
              className="px-4 py-2 border border-border rounded-xl text-xs font-semibold text-text hover:bg-surface-hover shrink-0"
            >
              Open tour
            </button>
          </div>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              data-track-exempt="duplicate: opens Settings also linked from Profile matching card"
              className="w-full py-3 border border-border rounded-2xl text-xs font-semibold text-text hover:bg-surface-hover transition-colors"
            >
              Open Settings &amp; Security
            </button>
          )}
        </div>
        <ChatIntroStoriesDialog
          open={chatTourOpen}
          onClose={() => setChatTourOpen(false)}
          onExploreDiscover={() => {
            setChatTourOpen(false);
            onNavigateToDiscovery?.();
          }}
          onAddByUsername={() => {
            setChatTourOpen(false);
            onOpenMrOneHookChat?.();
          }}
        />
      </div>

      {/* Profile editor tab panel (default visible so SSR & existing flows work unchanged) */}
      <div
        role="tabpanel"
        id="profile-hub-panel-profile"
        aria-labelledby="profile-hub-tab-profile"
        hidden={hubTab !== 'profile'}
        className="space-y-12"
      >
      <ProfileAccountRows
        userId={user.id}
        showMatching={!matchingOn}
        erasing={erasing}
        onOpenMatching={showMatchingBuilder}
      />

      <div ref={matchingSectionRef} className="scroll-mt-4 empty:hidden">
      <MatchingStatusCard
        matchingStatus={userState?.matching.status}
        hasMatchingProfile={hasMatchingProfile}
        draftExpiresAt={user.matchingStatus === 'DRAFT' ? user.draftExpiresAt : undefined}
        building={building}
        busy={matchingMode.busy}
        gaps={matchingMode.gaps}
        message={enableMessage}
        onBuild={() => setBuilding(true)}
        onTurnOn={() => void turnOnMatching()}
        onOpenSettings={onOpenSettings}
      />
      </div>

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
      

      <div className="bg-surface-card text-text space-y-6">
        {/* Instagram-style profile header */}
        <div className="flex flex-col items-center gap-4 pt-4">
          {/* Circular profile photo */}
          <div
            className="relative"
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

            {/* Floating Live Preview on Hover */}
            <ProfilePreviewHoverCard
              isVisible={isHoveringAvatar && !showFullPreview}
              profileData={previewProfileData}
              onClickFullPreview={() => {
                setIsHoveringAvatar(false);
                setShowFullPreview(true);
              }}
            />
          </div>

          {/* Name + verification */}
          <div className="text-center space-y-1">
            <div className="flex items-center justify-center gap-2">
              <h2 className="text-lg font-semibold text-text">
                {user.displayName || 'Anonymous'}, {displayAge ?? '—'}
              </h2>
              {user.verified && (
                <CheckCircle2 className="w-4 h-4 text-ig-blue fill-ig-blue" />
              )}
            </div>
            <div className="flex items-center justify-center gap-2 text-xs text-text-secondary">
              <span className="px-2 py-0.5 bg-surface border border-border rounded-full text-[10px] font-semibold">
                {tierLabel}
              </span>
              <ModerationBadge
                status={effectiveModerationStatus}
                showLabel
                className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-text-secondary">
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

            {basic.bio && (
              <p className="text-sm text-text text-center max-w-md mx-auto leading-relaxed opacity-90">
                {basic.bio}
              </p>
            )}

            {/* Edit Profile / Preview button */}
            <button
              type="button"
              onClick={() => setShowFullPreview(true)}
              {...trackProps(UiElement.PROFILE_PREVIEW_OPEN)}
              className="w-full max-w-xs mx-auto py-2 bg-surface hover:bg-surface-hover border border-border text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer text-text"
            >
              <Eye className={ICON_SECTION.section.rowIcon} /> Preview Profile
            </button>
          </div>

        {/* Photo Gallery — IG 3-column grid */}
        <div className="space-y-3 pt-4 border-t border-border">
          <div className="flex items-center justify-between px-1">
            <span className="text-sm font-semibold flex items-center gap-2">
              <ImageIcon className={ICON_SECTION.section.headingIcon} /> Photos ({photos.length}/6)
            </span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingPhoto || photos.length >= 6}
              {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
              className="py-1.5 px-4 bg-accent text-bg text-xs font-semibold rounded-lg hover:opacity-90 transition-opacity flex items-center gap-1.5 disabled:opacity-40"
            >
              {uploadingPhoto ? <LoadingSpinner /> : <Plus className={ICON_SECTION.section.actionIcon} />} Add
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {photos.map((photo, index) => (
              <div
                key={index}
                className="relative aspect-square overflow-hidden bg-surface group"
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
                  className="absolute top-2 right-2 p-1.5 bg-black/70 hover:bg-red-600 text-white opacity-0 group-hover:opacity-100 transition-all shadow z-10"
                  title="Remove Photo"
                >
                  <Trash2 className={ICON_SECTION.section.rowIcon} />
                </button>
                {index === 0 && (
                  <div className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2 py-1 bg-accent text-bg text-[9px] font-black uppercase tracking-widest shadow z-10 whitespace-nowrap">
                    Profile Pic
                  </div>
                )}
                {index > 0 && (
                  <button
                    type="button"
                    onClick={() => setPrimaryPhoto(index)}
                    {...trackProps(UiElement.PROFILE_EDIT_PHOTO_SET_PRIMARY)}
                    className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2 py-1 bg-black/70 hover:bg-accent hover:text-bg text-white text-[9px] font-black uppercase tracking-widest opacity-0 group-hover:opacity-100 transition-all shadow z-10 whitespace-nowrap"
                  >
                    Set Profile Pic
                  </button>
                )}
              </div>
            ))}
            {photos.length < 6 && (
              <div
                onClick={() => fileInputRef.current?.click()}
                {...trackProps(UiElement.PROFILE_EDIT_PHOTO_ADD)}
                className="aspect-[3/4] border-2 border-dashed border-border hover:border-accent flex flex-col items-center justify-center gap-2 cursor-pointer text-text-muted hover:text-accent p-4 text-center transition-all"
              >
                <Plus className="w-5 h-5" />
                <span className="text-[10px] font-black uppercase tracking-widest">Add Photo</span>
              </div>
            )}
          </div>
        </div>

        <div className="space-y-6 pt-6 border-t border-border">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-[0.3em] font-black text-accent flex items-center gap-2">
              <Sparkles className={ICON_SECTION.section.headingIcon} /> Written Prompts ({promptsList.length} Prompts)
            </span>
            
          </div>

          <div className="space-y-3">
            {promptsList.map((p, index) => (
              <div
                key={p.promptId}
                className="p-4 border border-border bg-surface flex items-start justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-black uppercase tracking-widest text-accent">
                      {p.promptId}
                    </span>
                    <ModerationBadge
                      status={fieldStatus['prompt:' + p.promptId] || fieldStatus['prompt:' + index]}
                      showLabel
                    />
                  </div>
                  <p className="text-xs font-serif italic text-text leading-relaxed">
                    "{p.answer}"
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => removePrompt(p.promptId)}
                  {...trackProps(UiElement.PROFILE_EDIT_PROMPT_REMOVE)}
                  className="text-text-muted hover:text-red-600 p-1"
                  title="Remove prompt"
                >
                  <Trash2 className={ICON_SECTION.section.rowIcon} />
                </button>
              </div>
            ))}
          </div>

          <div className="p-4 border border-border/70 bg-bg/20 space-y-3">
            <label className="text-[10px] uppercase tracking-widest font-black opacity-60 block">
              Add a Conversation Starter / Prompt
            </label>
            <select
              value={newPromptId}
              onChange={(e) => {
                trackUi(UiElement.SHARED_PROMPT_PRESET_SELECT, { context: Screen.PROFILE_EDIT });
                setNewPromptId(e.target.value);
              }}
              className="field-input text-xs font-bold"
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
                placeholder="Write your compelling answer..."
                className="field-input flex-1"
              />
              <button
                type="button"
                onClick={addPrompt}
                {...trackProps(UiElement.PROFILE_EDIT_PROMPT_ADD)}
                className="py-2 px-5 bg-accent text-bg text-xs font-bold uppercase tracking-widest hover:bg-accent/90 transition-all shadow"
              >
                Save
              </button>
            </div>
          </div>

        <div className="space-y-6 pt-6 border-t border-border">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-[0.3em] font-black text-accent flex items-center gap-2">
              <Mic className={ICON_SECTION.section.headingIcon} /> What they want you to know in their voice
            </span>
            {!audioPromptKey && !showAudioRecorder && (
              <button
                type="button"
                onClick={() => setShowAudioRecorder(true)}
                {...trackProps(UiElement.PROFILE_EDIT_VOICE_ADD)}
                className="py-2 px-4 border border-border hover:border-accent text-[10px] font-black uppercase tracking-widest text-text hover:text-accent transition-all flex items-center gap-1.5"
              >
                <Mic className={ICON_SECTION.section.actionIcon} /> Add Voice Note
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
            <div className="flex items-center gap-2 text-xs font-bold text-text-muted p-4 bg-bg/20 border border-border">
              <LoadingSpinner /> Uploading voice note...
            </div>
          )}

          {audioPromptKey && !uploadingAudio && (
            <div className="p-4 border border-border bg-surface flex items-center justify-between gap-4">
              <div className="flex items-center gap-4 flex-1">
                <button
                  type="button"
                  onClick={togglePlayAudio}
                  {...trackProps(UiElement.PROFILE_VOICE_PLAY, { value: isPlayingAudio ? 'pause' : 'play' })}
                  className="w-10 h-10 rounded-full bg-accent text-bg flex items-center justify-center shadow hover:bg-accent/90 shrink-0"
                >
                  {isPlayingAudio ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-1" />}
                </button>
                <div className="flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-black uppercase tracking-widest text-accent flex items-center gap-1.5">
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
                    <span className="text-[10px] font-mono text-text-muted">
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
                className="text-text-muted hover:text-red-600 p-2 shrink-0 ml-4"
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

        </div>

        <div className="grid lg:grid-cols-[1fr_1.2fr] gap-10 pt-6 border-t border-border">
          <section className="space-y-6">
            <div>
              <div className="text-[10px] uppercase tracking-[0.3em] font-black text-accent">
                Your Matching Basics
              </div>
              <p className="mt-1 text-xs opacity-50 leading-relaxed">
                Shown on your discovery card, to people Discover shows you to.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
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
                  className="field-input"
                />
              </Field>
            </div>

            <div className="space-y-2">
              <label className="text-[9px] uppercase tracking-[0.25em] font-black opacity-40 block">
                Your Gender *
              </label>
              <div className="grid grid-cols-3 gap-2">
                {GENDER_OPTIONS.map((g) => (
                  <button
                    key={g.value}
                    type="button"
                    onClick={() => setGender(g.value)}
                    {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT, { targetId: g.value })}
                    className={`py-2.5 px-3 text-[10px] font-black uppercase tracking-widest border transition-all ${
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
              <label className="text-[9px] uppercase tracking-[0.25em] font-black opacity-40 block">
                Interested In *
              </label>
              <div className="grid grid-cols-3 gap-2">
                {GENDER_OPTIONS.map((g) => {
                  const active = interestedInGenders.includes(g.value);
                  return (
                    <button
                      key={g.value}
                      type="button"
                      onClick={() => toggleInterestedIn(g.value)}
                      {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT, { targetId: g.value })}
                      className={`py-2.5 px-3 text-[10px] font-black uppercase tracking-widest border transition-all flex items-center justify-center gap-1.5 ${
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

            <div className="grid grid-cols-2 gap-4">
              <Field
                label="Work / Job"
                badge={<ModerationBadge status={fieldStatus.work || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
              >
                <input
                  value={basic.work}
                  onChange={(e) => setBasic((prev) => ({ ...prev, work: e.target.value }))}
                  placeholder="e.g. Architect, Founder"
                  className="field-input"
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
                  className="field-input"
                />
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <Field
                label="Hometown"
                badge={<ModerationBadge status={fieldStatus.hometown || (user.moderationStatus === 'APPROVED' ? 'APPROVED' : undefined)} showLabel />}
              >
                <input
                  value={basic.hometown}
                  onChange={(e) => setBasic((prev) => ({ ...prev, hometown: e.target.value }))}
                  placeholder="e.g. Mumbai, New York"
                  className="field-input"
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
                  className="field-input"
                />
              </Field>
            </div>
          </section>

          <section className="space-y-6">
            <div>
              <div className="text-[10px] uppercase tracking-[0.3em] font-black text-accent flex items-center gap-2">
                <SlidersHorizontal className={ICON_SECTION.section.headingIcon} /> Lifestyle & Match Settings
              </div>
              <p className="mt-1 text-xs opacity-50 leading-relaxed">
                Refine your lifestyle values and discovery parameters.
              </p>
            </div>

            {!matchingOn && (
              <p className="text-xs text-text-secondary">
                Discovery preferences open once matching is on.
              </p>
            )}
            {matchingOn && (
            <>
            <div className="grid grid-cols-3 gap-4">
              <Field label="Distance (km)">
                <input
                  value={optional.maxDistanceKm}
                  type="number"
                  min="1"
                  onChange={(e) =>
                    setOptional((prev) => ({ ...prev, maxDistanceKm: e.target.value }))
                  }
                  className="field-input"
                />
              </Field>
              <Field label="Min Age">
                <input
                  value={optional.minAge}
                  type="number"
                  min="18"
                  onChange={(e) => setOptional((prev) => ({ ...prev, minAge: e.target.value }))}
                  className="field-input"
                />
              </Field>
              <Field label="Max Age">
                <input
                  value={optional.maxAge}
                  type="number"
                  min="18"
                  onChange={(e) => setOptional((prev) => ({ ...prev, maxAge: e.target.value }))}
                  className="field-input"
                />
              </Field>
            </div>

            <HidePastHooksPreference
              tier={userState?.subscriptionTier}
              value={Boolean(prefs?.hidePastHooks)}
              onChange={async (next) => {
                try {
                  await savePreferences({ hidePastHooks: next });
                } catch {
                  showToast('Could not save that preference. Please try again.', 'error');
                }
              }}
            />

            <SuggestionsSection paid={isPaidSubscriptionTier(userState?.subscriptionTier)} />

            <TraditionsSection />
            </>
            )}

            <div className="grid grid-cols-2 gap-4">
              <Field label="Relationship Goal">
                <select
                  value={optional.relationshipType}
                  onChange={(e) =>
                    setOptional((prev) => ({ ...prev, relationshipType: e.target.value }))
                  }
                  className="field-input"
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
                  className="field-input"
                >
                  {WANTS_KIDS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <Field label="Smoking">
                <select
                  value={optional.smoking}
                  onChange={(e) => setOptional((prev) => ({ ...prev, smoking: e.target.value }))}
                  className="field-input"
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
                  className="field-input"
                >
                  {DRINKING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <Field label="Religion / Philosophy">
                <select
                  value={optional.religion}
                  onChange={(e) => setOptional((prev) => ({ ...prev, religion: e.target.value }))}
                  className="field-input"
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
                  className="field-input"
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

        <section className="space-y-3 pt-6 border-t border-border" aria-labelledby="birth-time-place-title">
          <h3
            id="birth-time-place-title"
            className="text-[10px] uppercase tracking-[0.3em] font-black text-accent flex items-center gap-2"
          >
            <MapPin className={ICON_SECTION.section.headingIcon} aria-hidden="true" /> Birth time and place
          </h3>
          <BirthTimePlaceFields value={birthTimePlace} onChange={setBirthTimePlace} surface="profile" />
        </section>

        <div className="flex gap-6 pt-4 border-t border-border">
          <button
            onClick={handleSaveMatchingDetails}
            disabled={savingProfile}
            {...trackProps(UiElement.PROFILE_EDIT_SAVE)}
            className="flex-1 py-5 bg-accent text-bg text-[11px] font-black uppercase tracking-[0.4em] hover:scale-[1.01] shadow-2xl transition-all disabled:opacity-40"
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
      </div>

      {/* Mr.OneHook AI tab panel */}
      <div
        role="tabpanel"
        id="profile-hub-panel-ai"
        aria-labelledby="profile-hub-tab-ai"
        hidden={hubTab !== 'ai'}
      >
        <ProfileMrOneHookTabCard
          userId={user.id}
          onOpenChat={() => onOpenMrOneHookChat?.()}
        />
      </div>
    </motion.div>
  );
}

/**
 * Where the member stands with matching: off (offer to build a matching profile), a draft (its 30-day
 * clock, and turning matching on), on, or erasing after an opt-out.
 */
function MatchingStatusCard({
  matchingStatus,
  hasMatchingProfile,
  draftExpiresAt,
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
  building: boolean;
  busy: boolean;
  gaps: string[];
  message: string | null;
  onBuild: () => void;
  onTurnOn: () => void;
  onOpenSettings?: () => void;
}) {
  if (matchingStatus === 'ON') return null;
  return (
    <section
      aria-labelledby="matching-status-title"
      className="bg-surface border border-border rounded-2xl p-5 space-y-3 text-text"
    >
      <h2 id="matching-status-title" className="text-sm font-semibold">
        {matchingStatus === 'ERASING' ? MATCHING_COPY.erasingTitle : 'Your matching profile'}
      </h2>
      {matchingStatus === 'ERASING' ? (
        <p className="text-xs text-text-secondary leading-relaxed">{MATCHING_COPY.erasingBody}</p>
      ) : (
        <>
          <p className="text-xs text-text-secondary leading-relaxed">
            {hasMatchingProfile
              ? draftNotice(draftExpiresAt)
              : 'Matching is off, so you use OneHook for chats only. Build a matching profile to find someone new in Discover; it stays private until you turn matching on.'}
          </p>
          {gaps.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-red-600 space-y-0.5" aria-label="What your matching profile still needs">
              {gaps.map((g) => (
                <li key={g}>{gapCopy(g)}</li>
              ))}
            </ul>
          )}
          {message && gaps.length === 0 && <p className="text-xs text-red-600" role="alert">{message}</p>}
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
            {hasMatchingProfile && (
              <button
                type="button"
                onClick={onTurnOn}
                disabled={busy}
                {...trackProps(UiElement.SETTINGS_MATCHING_ENABLE, { context: Screen.PROFILE })}
                className="py-2 px-4 bg-accent text-bg text-xs font-semibold rounded-lg hover:opacity-90 transition-opacity disabled:opacity-40 cursor-pointer"
              >
                {busy ? 'Turning on…' : 'Turn on matching'}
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
        </>
      )}
    </section>
  );
}

/**
 * INFINITY-only history filter (R26, E39): "Hide people I've hooked with before". Gated by the session
 * tier on the server too (403 PREMIUM_REQUIRED, and neutralised after a downgrade); other tiers see it
 * locked with the upgrade prompt.
 */
function HidePastHooksPreference({
  tier,
  value,
  onChange,
}: {
  tier?: SubscriptionTier;
  value: boolean;
  onChange: (next: boolean) => Promise<void>;
}) {
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const label = 'Hide people I’ve hooked with before';
  const detail = 'Discover never shows you anyone you have been hooked with, even after the 30-day pause ends.';
  if (tier !== SubscriptionTier.INFINITY) {
    return (
      <div className="space-y-2" data-testid="hide-past-hooks-locked">
        <button
          type="button"
          onClick={() => setUpgradeOpen(true)}
          {...trackProps(UiElement.PREFERENCES_LOCKED_FILTER_TAP)}
          className="w-full text-left border border-dashed border-border p-3 space-y-1 cursor-pointer opacity-80"
          aria-label={`${label}, locked`}
        >
          <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.3em] font-black opacity-60">
            <LockIcon /> {label}
          </span>
          <span className="block text-xs text-text-secondary">{detail}</span>
        </button>
        {upgradeOpen && (
          <UpgradeDialog
            feature={label}
            detail={detail}
            tierName={tierName(SubscriptionTier.INFINITY)}
            element={UiElement.PREFERENCES_UPGRADE_OPEN}
            onClose={() => setUpgradeOpen(false)}
          />
        )}
      </div>
    );
  }
  return (
    <label className="flex items-start justify-between gap-4 border border-border p-3 cursor-pointer" data-testid="hide-past-hooks">
      <span className="space-y-1">
        <span className="block text-[10px] uppercase tracking-[0.3em] font-black opacity-60">{label}</span>
        <span className="block text-xs text-text-secondary">{detail}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        className="mt-1 w-5 h-5 accent-current shrink-0"
        checked={value}
        disabled={saving}
        aria-checked={value}
        onChange={async (e) => {
          const next = e.target.checked;
          trackUi(UiElement.PREFERENCES_HIDE_PAST_HOOKS_TOGGLE, { value: next ? 'on' : 'off' });
          setSaving(true);
          try {
            await onChange(next);
          } finally {
            setSaving(false);
          }
        }}
      />
    </label>
  );
}


function Field({ label, badge, children }: { label: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[9px] uppercase tracking-[0.25em] font-black opacity-40">{label}</span>
        {badge}
      </div>
      {children}
    </label>
  );
}
