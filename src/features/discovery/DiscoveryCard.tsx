import React, { useState, useRef, useEffect } from 'react';
import {
  BadgeCheck, BadgeInfo, BookOpen, Briefcase, Building2, Cigarette, Diamond, Dumbbell,
  Globe, GraduationCap, Hand, Heart, Home, Landmark, Leaf, MapPin, Moon, Pause, Pill,
  Play, RotateCcw, Ruler, Search, Sparkles, Star, User, Users, Baby, Volume2, Wine, type LucideIcon,
} from 'lucide-react';
import { MatchHighlightCards } from './MatchHighlightCards';
import { ProfilePhoto } from '../../components/common/ProfileMedia';
import { promptTitle } from '../../lib/written-prompts';
import { useVoiceSource } from '../../utils/media-url';
import { mediaLikeType, type LikeTarget } from './like-target';
import { trackMediaView, trackSectionView, trackPromptView, Screen, CardVariant, UiElement, trackProps } from '../../lib/analytics/analytics';
import { usePhotoLightbox } from '../../components/common/PhotoLightbox';
import { RoseIcon } from '../../components/ui/RoseIcon';

/**
 * DiscoveryCard — the canonical profile surface, matched to the iOS app (the UI source of truth,
 * ios/OneHook/DiscoverCardView.swift) so discovery looks and measures the same on every device.
 *
 * A SINGLE vertical scroll of consistent "element cards" INTERLEAVED — photo, vitals, prompt, photo,
 * bio, voice, photo, prompt, interests, photo, lifestyle, prompt, remaining media/prompts, then
 * causes/communities/qualities. Interleaving (rather than a photo carousel then homogeneous blocks)
 * is prioritised first by what a dater wants to see — alternating media with text sustains attention
 * and surfaces a commentable element (the only way to like) early and repeatedly — and second by
 * analytics: the scroll passes three section anchors (PHOTOS → BIO → INTERESTS) so `section_view`
 * reports consideration depth exactly as iOS's `reportVisibleSection`, each photo emits `media_view`
 * dwell, and each prompt emits `prompt_view`. All discovery signals carry `cardVariant: 'interleaved'`
 * (same design as iOS) plus the server-stamped platform, so metrics aggregate and segment correctly.
 */

export interface DiscoveryProfileData {
  id?: string;
  name?: string;
  displayName?: string;
  age?: number | string;
  location?: string | { lat?: number; lng?: number; geohash?: string };
  currentLocation?: string;
  hometown?: string;
  distance?: number;
  distanceKm?: number;
  verified?: boolean;
  score?: number;
  recommendationReason?: string;
  /** 'ONEHOOK_INTELLIGENCE' | 'MR_ONEHOOK' (from the discover API). */
  matchFinder?: string;
  matchFinderLabel?: string;
  /** Why this candidate is shown (from the discover API). */
  reasoning?: string;
  /** Every reason this is a good match, one per source; empty when none (then no cards show). */
  matchHighlights?: import('onehook-api-client').MatchHighlight[];
  photos?: string[];
  pictures?: string[];
  videos?: string[];
  interestedIn?: string[];
  pictureTransforms?: Record<string, string>;
  bio?: string;
  work?: string;
  education?: string;
  height?: number | string;
  prompts?: Array<{ promptId: string; answer: string }>;
  audioPrompt?: string;
  interests?: string[];
  languages?: string[];
  relationshipType?: string;
  wantsKids?: string;
  smokingStatus?: string;
  drinkingStatus?: string;
  cannabisStatus?: string;
  religion?: string;
  starSign?: string;
  exercise?: string;
  causes?: string[];
  communities?: string[];
  qualities?: string[];
  gender?: string;
  [key: string]: any;
}

export const discoveryCardColumn = 'w-full max-w-[500px] mx-auto px-0 sm:px-4 pb-4';

// Read-only previews omit all deck controls, including disabled demonstrations.
type PreviewMode = boolean | 'read-only';

export interface DiscoveryCardProps {
  key?: React.Key;
  candidate: DiscoveryProfileData;
  /** PASS the candidate (LEFT). The only non-comment action left on the deck. */
  onPass?: () => void;
  /** Open the comment composer for a specific element (Hinge-style comment-to-like). */
  onComment?: (target: LikeTarget) => void;
  onPreviewComment?: (target: LikeTarget) => void;
  /** The Discover deck passes null to show Back disabled. Other card surfaces omit it. */
  onUndo?: (() => void) | null;
  /** Send a rose — a daily-limited super-like on the whole profile (mirrors iOS RoseButton). */
  onRose?: () => void;
  /** Available roses for the badge / desaturated "spent" state; null = not yet known. */
  rosesRemaining?: number | null;
  /** Full deck appearance, without matching writes or candidate impressions. */
  isPreview?: PreviewMode;
  /** Full-screen photos are available in the editor, but not a transient hover or upgrade preview. */
  allowPhotoZoom?: boolean;
  className?: string;
}

type Section = 'PHOTOS' | 'BIO' | 'INTERESTS';
const CARD_VARIANT = CardVariant.INTERLEAVED; // matches the iOS discovery card design

const humanize = (v: string): string => v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const mediaTypeOf = (key: string): 'image' | 'video' => (mediaLikeType(key) === 'VIDEO' ? 'video' : 'image');

/** The single consistent surface every profile element renders in (mirrors iOS makeElementCard). */
function ElementCard({
  title,
  children,
  className = '',
}: {
  title?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`bg-surface border border-border rounded-xl p-4 space-y-2 ${className}`}>
      {title && (
        <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary block">
          {title}
        </span>
      )}
      {children}
    </div>
  );
}

/** A small "comment to like" affordance shown on/next to a likeable element. */
function CommentButton({
  isPreview,
  onComment,
  target,
  displayName,
  label = 'Comment',
  className = '',
}: {
  isPreview: PreviewMode;
  onComment?: (t: LikeTarget) => void;
  target: LikeTarget;
  displayName: string;
  label?: string;
  className?: string;
}) {
  if (isPreview === 'read-only' || (!isPreview && !onComment)) return null;
  return (
    <button
      type="button"
      disabled={!onComment}
      onClick={(e) => {
        e.stopPropagation();
        onComment?.(target);
      }}
      aria-label={`Comment on ${displayName}'s ${target.label.toLowerCase()} to like`}
      {...isPreview ? trackProps(UiElement.PROFILE_PREVIEW_OPEN) : trackProps(UiElement.DISCOVER_ELEMENT_LIKE, { value: target.type })}
      className={`inline-flex items-center gap-1.5 text-xs font-semibold bg-surface-card text-text border border-border rounded-full px-3 py-1.5 hover:bg-surface-hover transition-colors cursor-pointer disabled:cursor-default ${className}`}
    >
      <Heart className="w-3.5 h-3.5 text-red-500 fill-red-500" /> {label}
    </button>
  );
}

/**
 * A single inline photo (3:4) that reports `media_view` dwell: starts a clock when the photo is
 * ≥50% visible and emits the dwell when it scrolls out of view or the card unmounts (deck advance).
 */
function PhotoBlock({
  photoKey,
  isVideo,
  index,
  candidateId,
  transform,
  isPreview,
  onComment,
  displayName,
  onOpen,
}: {
  photoKey: string;
  isVideo: boolean;
  index: number;
  candidateId?: string;
  transform?: string;
  isPreview: PreviewMode;
  onComment?: (t: LikeTarget) => void;
  displayName: string;
  /** Open this photo full screen. */
  onOpen?: (index: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const startRef = useRef<number | null>(null);
  useEffect(() => {
    if (isPreview) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const flush = () => {
      if (startRef.current != null) {
        trackMediaView(photoKey, isVideo ? 'video' : 'image', {
          dwellMs: Date.now() - startRef.current,
          index,
          viewedUserId: candidateId,
          context: Screen.DISCOVER,
          cardVariant: CARD_VARIANT,
        });
        startRef.current = null;
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio >= 0.5) {
            if (startRef.current == null) startRef.current = Date.now();
          } else {
            flush();
          }
        }
      },
      { threshold: [0, 0.5, 1] }
    );
    io.observe(el);
    return () => {
      io.disconnect();
      flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoKey, isVideo, index, candidateId, isPreview]);

  return (
    <div ref={ref} className="relative aspect-[3/4] overflow-hidden rounded-xl border border-border bg-surface group">
      <button
        type="button"
        onClick={() => onOpen?.(index)}
        disabled={!onOpen}
        aria-label={`View ${displayName}'s ${isVideo ? 'video' : 'photo'} ${index + 1} full screen`}
        {...trackProps(UiElement.DISCOVER_PHOTO_OPEN, { index })}
        className="block w-full h-full cursor-zoom-in disabled:cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        {isVideo ? (
          <span className="inline-flex items-center gap-2 text-text-secondary">
            <Play className="h-5 w-5" aria-hidden /> Play video
          </span>
        ) : (
          <ProfilePhoto src={photoKey} alt={displayName} eager={index === 0} transform={transform} />
        )}
      </button>
      <div className="absolute bottom-3 right-3 z-10">
        <CommentButton
          isPreview={isPreview}
          onComment={onComment}
          displayName={displayName}
          label={isVideo ? 'Like video' : 'Like photo'}
          target={{
            type: isVideo ? 'VIDEO' : 'PHOTO',
            ref: photoKey,
            label: isVideo ? 'Video' : 'Photo',
          }}
        />
      </div>
    </div>
  );
}

/** A written prompt that reports `prompt_view` once when it first scrolls into view. */
function PromptBlock({
  prompt,
  candidateId,
  isPreview,
  onComment,
  displayName,
}: {
  prompt: { promptId: string; answer: string };
  candidateId?: string;
  isPreview: PreviewMode;
  onComment?: (t: LikeTarget) => void;
  displayName: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const firedRef = useRef(false);
  useEffect(() => {
    if (isPreview) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio >= 0.5 && !firedRef.current) {
            firedRef.current = true;
            trackPromptView(prompt.promptId, { viewedUserId: candidateId, cardVariant: CARD_VARIANT });
          }
        }
      },
      { threshold: [0, 0.5, 1] }
    );
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt.promptId, candidateId, isPreview]);

  return (
    <div ref={ref}>
      <ElementCard title={promptTitle(prompt.promptId)}>
        <p className="text-sm text-text leading-snug font-medium break-words">{prompt.answer}</p>
        <CommentButton
          isPreview={isPreview}
          onComment={onComment}
          displayName={displayName}
          label="Reply"
          target={{ type: 'PROMPT', ref: prompt.promptId, label: 'Prompt', preview: prompt.answer }}
        />
      </ElementCard>
    </div>
  );
}

export function DiscoveryCard({
  candidate,
  onPass,
  onComment: onLiveComment,
  onPreviewComment,
  onRose,
  onUndo,
  rosesRemaining,
  isPreview = false,
  allowPhotoZoom = !isPreview,
  className = '',
}: DiscoveryCardProps) {
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const onComment = isPreview ? onPreviewComment : onLiveComment;
  const readOnly = isPreview === 'read-only';
  const roseLabel = rosesRemaining == null ? 'Send a rose'
    : `Send a rose, ${rosesRemaining} ${onUndo === undefined ? 'left today' : 'available'}`;
  const canComment = !readOnly && (isPreview || typeof onComment === 'function');
  const pictures =
    candidate.photos && candidate.photos.length > 0
      ? candidate.photos
      : candidate.pictures && candidate.pictures.length > 0
      ? candidate.pictures
      : [];
  const displayName = candidate.displayName || candidate.name || 'Anonymous';
  const videos = new Set([...pictures.filter(key => mediaTypeOf(key) === 'video'), ...(candidate.videos ?? [])]);
  const photos = [...new Set([...pictures, ...videos])].filter(Boolean);
  const { open: openPhoto, lightbox } = usePhotoLightbox({
    photos,
    profileMedia: { transforms: candidate.pictureTransforms, videos },
    ownerName: displayName,
    trackContext: isPreview ? undefined : Screen.DISCOVER,
    viewedUserId: isPreview ? undefined : candidate.id,
  });
  const age = candidate.age ? Number(candidate.age) : null;
  const km = candidate.distanceKm ?? candidate.distance;
  const distance = km == null ? '' : km.toFixed(1) + ' km away';
  const location = distance || (typeof candidate.location === 'string' ? candidate.location
    : candidate.currentLocation || candidate.hometown || '');
  const audioKey = candidate.audioPrompt || '';
  const voice = useVoiceSource(audioKey);
  const interests = (candidate.interests || []).filter((i) => !!i);

  // ── section_view: report the top-most visible section anchor as the user scrolls, with dwell
  // (mirrors iOS reportVisibleSection). No-op unless analytics is enabled + consented.
  const photosAnchor = useRef<HTMLDivElement>(null);
  const bioAnchor = useRef<HTMLDivElement>(null);
  const interestsAnchor = useRef<HTMLDivElement>(null);
  const currentSectionRef = useRef<Section>('PHOTOS');
  const sectionStartRef = useRef<number>(Date.now());
  useEffect(() => {
    if (isPreview) return;
    const anchors: Array<[Section, React.RefObject<HTMLDivElement>]> = [
      ['PHOTOS', photosAnchor],
      ['BIO', bioAnchor],
      ['INTERESTS', interestsAnchor],
    ];
    const THRESHOLD = 140;
    const report = () => {
      let current: Section = 'PHOTOS';
      for (const [name, ref] of anchors) {
        const el = ref.current;
        if (el && el.getBoundingClientRect().top <= THRESHOLD) current = name;
      }
      if (current !== currentSectionRef.current) {
        const now = Date.now();
        trackSectionView(currentSectionRef.current, {
          viewedUserId: candidate.id,
          dwellMs: now - sectionStartRef.current,
          context: Screen.DISCOVER,
          cardVariant: CARD_VARIANT,
        });
        currentSectionRef.current = current;
        sectionStartRef.current = now;
      }
    };
    window.addEventListener('scroll', report, true);
    report();
    return () => {
      window.removeEventListener('scroll', report, true);
      trackSectionView(currentSectionRef.current, {
        viewedUserId: candidate.id,
        dwellMs: Date.now() - sectionStartRef.current,
        context: Screen.DISCOVER,
        cardVariant: CARD_VARIANT,
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate.id, isPreview]);

  const handleAudioTimeUpdate = () => audioRef.current && setPlaybackProgress(audioRef.current.currentTime);
  const handleAudioLoadedMetadata = () => audioRef.current && setAudioDuration(audioRef.current.duration);
  const formatAudioTime = (seconds: number) => {
    if (!seconds || isNaN(seconds) || seconds === Infinity) return '00:00';
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };
  const togglePlayAudio = (e: React.MouseEvent) => {
    e.stopPropagation();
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
      if (!isPreview && audioKey) {
        trackMediaView(audioKey, 'voice', { viewedUserId: candidate.id, context: Screen.DISCOVER, cardVariant: CARD_VARIANT });
      }
    }
  };

  // ── Element builders (return JSX or null) ────────────────────────────────────
  const chip = (key: string, Icon: LucideIcon, label: string, raw?: string | number,
    selection?: string, prefix = '') => {
    if (raw == null || raw === '') return null;
    const interest = key === 'interests';
    const text = prefix + (['work', 'education', 'currentLocation', 'hometown', 'distance', 'height'].includes(key)
      ? String(raw) : humanize(String(raw).toLowerCase()));
    const target: LikeTarget = {
      type: interest ? 'INTEREST' : 'FIELD',
      ref: interest ? selection : selection ? key + ':' + selection : key,
      label, preview: text,
    };
    const classes = 'inline-flex items-center gap-2 px-3 py-2 rounded-full border border-border bg-surface-card text-xs font-medium text-text-secondary max-w-full';
    const body = <><Icon aria-hidden className="size-3.5 shrink-0" /><span className="break-words min-w-0">{text}</span></>;
    return canComment ? (
      <button key={target.ref} type="button" disabled={!onComment}
        className={classes + ' enabled:hover:bg-surface-hover enabled:cursor-pointer'}
        onClick={e => { e.stopPropagation(); onComment?.(target); }}
        aria-label={'Comment on ' + label.toLowerCase() + ' ' + (interest ? selection : text) + ' to like'}
        {...isPreview ? trackProps(UiElement.PROFILE_PREVIEW_OPEN) : trackProps(UiElement.DISCOVER_ELEMENT_LIKE, { value: target.type })}>
        {body}<Heart aria-hidden className="size-3.5 text-accent shrink-0" />
      </button>
    ) : <span key={target.ref} className={classes}>{body}</span>;
  };
  const group = (title: string, chips: React.ReactNode[]) => chips.some(Boolean)
    ? <ElementCard title={title}><div className="flex flex-wrap gap-2">{chips}</div></ElementCard>
    : null;
  const choices = (key: string, icon: LucideIcon, label: string, values?: string[], prefix?: string) =>
    (values ?? []).map(value => chip(key, icon, label, value, value, prefix));
  const vitalsEl = group('Details', [
    chip('distance', MapPin, 'Distance', distance),
    chip('height', Ruler, 'Height', candidate.height),
    chip('relationshipType', Search, 'Looking for', candidate.relationshipType),
    chip('gender', User, 'Gender', candidate.gender),
    ...choices('interestedIn', Users, 'Interested in', candidate.interestedIn, 'Into '),
    chip('work', Briefcase, 'Work', candidate.work),
    chip('education', GraduationCap, 'Education', candidate.education),
    chip('educationLevel', BookOpen, 'Education level', candidate.educationLevel),
    chip('hometown', Home, 'Hometown', candidate.hometown, undefined, 'From '),
    chip('currentLocation', Building2, 'Location', candidate.currentLocation, undefined, 'Lives in '),
  ]);

  const bioEl = candidate.bio ? (
    <ElementCard title="Bio">
      <p className="text-sm text-text leading-relaxed break-words">{candidate.bio}</p>
      <CommentButton isPreview={isPreview} onComment={onComment} displayName={displayName} label="Comment on bio" target={{ type: 'BIO', label: 'Bio', preview: candidate.bio }} />
    </ElementCard>
  ) : null;

  const voiceEl = audioKey ? (
    <ElementCard>
      <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          disabled={!voice.src || voice.failed}
          onClick={togglePlayAudio}
          {...trackProps(UiElement.DISCOVER_VOICE_PLAY, { value: isPlayingAudio ? 'pause' : 'play' })}
          className="w-10 h-10 rounded-full bg-ig-blue text-white flex items-center justify-center shrink-0 cursor-pointer hover:opacity-90"
          title={isPlayingAudio ? 'Pause Voice Note' : 'Play Voice Note'}
        >
          {isPlayingAudio ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-text flex items-center gap-1.5 min-w-0 truncate">
              <Volume2 className="w-3.5 h-3.5 shrink-0" /> <span className="truncate">{voice.failed ? "Voice note unavailable" : "Voice Note"}</span>
            </span>
            <span className="text-text-secondary font-mono text-[11px] shrink-0">
              {formatAudioTime(playbackProgress)} / {formatAudioTime(audioDuration)}
            </span>
          </div>
          <div className="h-1.5 w-full bg-border rounded-full overflow-hidden">
            <div className="h-full bg-ig-blue transition-all duration-100 ease-linear" style={{ width: `${audioDuration > 0 ? (playbackProgress / audioDuration) * 100 : 0}%` }} />
          </div>
        </div>
        <CommentButton isPreview={isPreview} onComment={onComment} displayName={displayName} label="Reply" target={{ type: 'VOICE', ref: audioKey, label: 'Voice note' }} className="!text-[11px] !py-1 !px-2.5 shrink-0" />
      </div>
      <audio
        ref={audioRef}
        src={voice.src}
        onError={voice.onError}
        onTimeUpdate={handleAudioTimeUpdate}
        onLoadedMetadata={handleAudioLoadedMetadata}
        onEnded={() => {
          setIsPlayingAudio(false);
          setPlaybackProgress(0);
          if (!isPreview && audioKey) {
            trackMediaView(audioKey, 'voice', { viewedUserId: candidate.id, context: Screen.DISCOVER, cardVariant: CARD_VARIANT, playedToCompletion: true });
          }
        }}
        className="hidden"
      />
    </ElementCard>
  ) : null;

  const interestsEl = group('Interests', choices('interests', Star, 'Interest', interests));
  const lifestyleEl = group('Lifestyle', [
    chip('drinkingStatus', Wine, 'Drinking', candidate.drinkingStatus),
    chip('smokingStatus', Cigarette, 'Smoking', candidate.smokingStatus),
    chip('cannabisStatus', Leaf, 'Cannabis', candidate.cannabisStatus),
    chip('drugsStatus', Pill, 'Drugs', candidate.drugsStatus),
    chip('wantsKids', Baby, 'Children', candidate.wantsKids),
    chip('familyPlans', Users, 'Family plans', candidate.familyPlans),
    chip('religion', Sparkles, 'Religion', candidate.religion),
    chip('starSign', Moon, 'Star sign', candidate.starSign),
    chip('exercise', Dumbbell, 'Exercise', candidate.exercise),
    chip('politicalView', Landmark, 'Politics', candidate.politicalView),
    ...choices('languages', Globe, 'Language', candidate.languages),
  ]);

  // ── Interleave assembly (mirrors iOS renderAllSections order) ─────────────────
  const media = photos.map((k, i) => ({ k, i }));
  let mi = 0;
  const nextPhoto = () => (mi < media.length ? media[mi++] : null);
  const promptList = (candidate.prompts || []).filter((p) => p.answer && p.answer.trim().length > 0);
  let pi = 0;
  const nextPrompt = () => (pi < promptList.length ? promptList[pi++] : null);

  const photoNode = (m: { k: string; i: number } | null) =>
    m ? (
      <PhotoBlock
        photoKey={m.k}
        isVideo={videos.has(m.k)}
        index={m.i}
        candidateId={candidate.id}
        transform={candidate.pictureTransforms?.[m.k]}
        isPreview={isPreview}
        onComment={onComment}
        displayName={displayName}
        onOpen={allowPhotoZoom ? openPhoto : undefined}
      />
    ) : null;
  const promptNode = () => {
    const p = nextPrompt();
    return p ? (
      <PromptBlock prompt={p} candidateId={candidate.id} isPreview={isPreview} onComment={onComment} displayName={displayName} />
    ) : null;
  };

  const entries: Array<{ node: React.ReactNode; marker?: Section }> = [];
  const placed = new Set<Section>();
  const add = (node: React.ReactNode | null, section?: Section) => {
    if (!node) return;
    let marker: Section | undefined;
    if (section && !placed.has(section)) {
      placed.add(section);
      marker = section;
    }
    entries.push({ node, marker });
  };

  add(photoNode(nextPhoto()), 'PHOTOS'); // 1. Photo 1
  add(vitalsEl, 'BIO'); // 2. Vitals (marks "about")
  add(promptNode()); // 3. Prompt 1
  add(photoNode(nextPhoto())); // 4. Photo 2
  add(bioEl, 'BIO'); // 5. Bio (marks about if there were no vitals)
  add(voiceEl); // 6. Voice
  add(photoNode(nextPhoto())); // 7. Photo 3
  add(promptNode()); // 8. Prompt 2
  add(interestsEl, 'INTERESTS'); // 9. Interests
  add(photoNode(nextPhoto())); // 10. Photo 4
  add(lifestyleEl); // 11. Lifestyle
  add(promptNode()); // 12. Prompt 3
  let takeMedia = true;
  while (mi < media.length || pi < promptList.length) {
    add(takeMedia ? photoNode(nextPhoto()) ?? promptNode() : promptNode() ?? photoNode(nextPhoto()));
    takeMedia = !takeMedia;
  }
  add(group('Causes', choices('causes', Hand, 'Causes', candidate.causes)));
  add(group('Communities', choices('communities', Users, 'Communities', candidate.communities)));
  add(group('Qualities', choices('qualities', Diamond, 'Qualities', candidate.qualities)));

  const anchorRefFor = (s: Section) => (s === 'PHOTOS' ? photosAnchor : s === 'BIO' ? bioAnchor : interestsAnchor);

  return (
    <article className={`w-full max-w-[470px] mx-auto bg-surface-card sm:border sm:border-border sm:rounded-2xl flex flex-col overflow-hidden select-none ${className}`}>
      {/* Match finder: who found this person and why. Mr. OneHook = from a OneHook suggestion (asked or
          inferred); OneHook Intelligence = profile details match the member's preferences. */}
      {candidate.matchHighlights !== undefined ? (
        <MatchHighlightCards highlights={candidate.matchHighlights} />
      ) : (candidate.matchFinderLabel || candidate.reasoning || candidate.recommendationReason) && (
        <div
          className={`border-b border-border px-4 py-3 text-[11px] leading-relaxed ${
            candidate.matchFinder === 'MR_ONEHOOK' ? 'bg-ig-blue/10 text-text' : 'bg-ig-blue/5 text-text-secondary'
          }`}
          data-match-finder={candidate.matchFinder || undefined}
        >
          {candidate.matchFinderLabel && (
            <span className="font-semibold not-italic mr-1.5">{candidate.matchFinderLabel}</span>
          )}
          <span className="italic">{candidate.reasoning || candidate.recommendationReason}</span>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 px-4 pt-4 sm:pt-5">
        <div className="min-w-0">
          <h2 className="text-2xl font-semibold tracking-tight text-text break-words">
            <span>{displayName}</span>{age && age > 0 ? <span className="font-normal">, {age}</span> : null}
          </h2>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-xs text-text-secondary">
            <span className="inline-flex items-center gap-1 font-medium">
              {candidate.verified
                ? <BadgeCheck className="size-4 text-sky-700 dark:text-sky-400" aria-hidden />
                : <BadgeInfo className="size-4" aria-hidden />}
              {candidate.verified ? 'Verified' : 'Not verified'}
            </span>
            {location && <span className="truncate border-l border-border pl-2">{location}</span>}
          </div>
        </div>
        {!readOnly && onUndo !== undefined && (
          <button
            type="button"
            disabled={!!isPreview || !onUndo}
            onClick={onUndo ?? undefined}
            aria-label="Undo last pass"
            title={onUndo ? 'Back to the last profile you passed' : isPreview ? 'Back requires a subscription and a previous pass' : 'No previous pass'}
            data-track-exempt="disabled: pending telemetry web parity enablement for discover.undo_button"
            className="pointer-events-auto ml-auto flex size-11 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-text enabled:hover:bg-surface-hover enabled:cursor-pointer disabled:opacity-40"
          >
            <RotateCcw className="pointer-events-none size-5" aria-hidden />
          </button>
        )}
        {!readOnly && (isPreview || onRose) && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (!isPreview && rosesRemaining !== 0) onRose?.();
            }}
            disabled={!!isPreview || rosesRemaining === 0}
            data-spent={rosesRemaining === 0}
            aria-label={roseLabel}
            title={roseLabel}
            {...trackProps(UiElement.DISCOVER_ROSE_BUTTON)}
            className="relative shrink-0 w-10 h-10 rounded-full flex items-center justify-center shadow hover:opacity-90 transition-all cursor-pointer disabled:cursor-default data-[spent=true]:opacity-50 ring-2 ring-rose-400/50 bg-gradient-to-br from-rose-100/80 via-amber-100/70 to-rose-200/80 dark:from-rose-950/60 dark:via-amber-900/40 dark:to-rose-900/60"
          >
            <RoseIcon spent={rosesRemaining === 0} size={40} />
            {onUndo === undefined && rosesRemaining != null && rosesRemaining > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-black/75 text-[9px] font-bold text-white flex items-center justify-center">
                {rosesRemaining}
              </span>
            )}
          </button>
        )}
      </div>

      {/* Interleaved element scroll */}
      <div className="p-4 space-y-4 flex-1">
        {entries.length === 0 ? (
          <p className="text-xs text-text-muted italic text-center py-8">Nothing shared here yet.</p>
        ) : (
          entries.map((e, idx) => (
            <React.Fragment key={idx}>
              {e.marker && <div ref={anchorRefFor(e.marker)} className="h-0 mb-0!" aria-hidden />}
              {e.node}
            </React.Fragment>
          ))
        )}

        {!readOnly && (isPreview || onPass) && (
          <div className="pt-2">
            <button
              type="button"
              disabled={!!isPreview}
              onClick={isPreview ? undefined : onPass}
              {...trackProps(UiElement.DISCOVER_PASS_BUTTON)}
              className="w-full py-3.5 border border-border rounded-full text-sm font-semibold text-text hover:bg-surface-hover transition-colors cursor-pointer disabled:cursor-default"
            >
              Pass
            </button>
            <p className="pt-3 text-center text-[11px] text-text-muted">To like, comment on something above</p>
          </div>
        )}
      </div>
      {lightbox}
    </article>
  );
}
