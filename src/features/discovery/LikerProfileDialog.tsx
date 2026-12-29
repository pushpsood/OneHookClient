import { useMatching } from '../matching/controls';
/**
 * Full profile sheet for someone who liked you, with Hinge-style like-back via CommentComposer
 * and HookFormingGuard confirmation (mirrors iOS `LikeBackFlow.swift` + `ProfileDetailViewController`).
 */
import { useEffect, useState } from 'react';
import { trackProps, UiElement } from '../../lib/analytics/analytics';
import { Heart, MapPin, Sparkles, X } from 'lucide-react';
import { RoseIcon } from '../../components/ui/RoseIcon';
import { ModalDialog } from '../../components/common/ModalDialog';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { useToast } from '../../components/common/Toast';
import { ProfileApi } from '../../api/profile';
import { confirmIntroduction } from '../../lib/confirm-introduction';
import { MatchingApi } from '../../api/matching';
import type { LikeTargetType, ReceivedLike } from '../../api/rest';
import type { CurrentHookAction, MatchingProfile } from '../../types';
import { useAppStore } from '../../store/app-store';
import { useArchiveStore } from '../../store/archive-store';
import { refreshUserStateInStore } from '../../hooks/use-api';
import { buildHookFormingPrompt, type HookFormingPromptSpec } from '../../lib/hook-forming-guard';
import { HookFormingGuardDialog } from '../chat/LetHookGoDialog';
import { DiscoveryCard, type DiscoveryProfileData } from './DiscoveryCard';
import { CommentComposer } from './CommentComposer';
import type { LikeTarget } from './like-target';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { errorMessage, isNotFound } from '../../lib/api-errors';

export function toCandidateData(like: Pick<ReceivedLike, 'fromUserId' | 'distanceKm'>, p: MatchingProfile | null | undefined): DiscoveryProfileData {
  const photos = p?.pictures ?? [];
  return {
    id: like.fromUserId,
    displayName: p?.displayName || like.fromUserId,
    name: p?.displayName || like.fromUserId,
    age: p?.age,
    distanceKm: like.distanceKm ?? undefined,
    verified: Boolean(p?.verified),
    bio: p?.bio,
    work: p?.work,
    education: p?.education,
    hometown: p?.hometown,
    currentLocation: p?.currentLocation,
    height: p?.height,
    photos,
    pictures: photos,
    videos: p?.videos,
    interestedIn: p?.interestedIn,
    educationLevel: p?.educationLevel,
    familyPlans: p?.familyPlans,
    politicalView: p?.politicalView,
    drugsStatus: p?.drugsStatus,
    pictureTransforms: p?.pictureTransforms,
    prompts: p?.prompts?.map((pr) => ({ promptId: pr.promptId, answer: pr.answer })),
    audioPrompt: p?.audioPrompt,
    interests: p?.interests,
    languages: p?.languages,
    relationshipType: p?.relationshipType,
    wantsKids: p?.wantsKids,
    smokingStatus: p?.smokingStatus,
    drinkingStatus: p?.drinkingStatus,
    cannabisStatus: p?.cannabisStatus,
    religion: p?.religion,
    starSign: p?.starSign,
    exercise: p?.exercise,
    causes: p?.causes,
    communities: p?.communities,
    qualities: p?.qualities,
    gender: p?.gender,
  };
}

export function LikerProfileDialog({
  open,
  onClose,
  like,
  initialProfile,
  onMatched,
  onActed,
}: {
  open: boolean;
  onClose: () => void;
  like: ReceivedLike | null;
  initialProfile?: MatchingProfile | null;
  onMatched?: (matchId?: string) => Promise<void> | void;
  onActed?: (userId: string) => void;
}) {
  const { showToast } = useToast();
  const { controls } = useMatching();
  const userState = useAppStore((s) => s.userState);
  const allowance = useArchiveStore((s) => s.list?.allowance);
  const [profile, setProfile] = useState<MatchingProfile | null | undefined>(initialProfile);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rosesRemaining, setRosesRemaining] = useState<number | null>(null);
  const [composer, setComposer] = useState<{ target: LikeTarget; kind: 'like' | 'rose' } | null>(null);
  const [guardPrompt, setGuardPrompt] = useState<HookFormingPromptSpec | null>(null);
  const [pendingSubmit, setPendingSubmit] = useState<{
    comment: string;
    likeTargetType: LikeTargetType;
    likeTargetRef?: string;
    likeKind: 'LIKE' | 'ROSE';
  } | null>(null);
  const [guardBusy, setGuardBusy] = useState(false);

  useEffect(() => {
    setProfile(initialProfile);
    setUnavailable(false);
    setLoading(false);
  }, [initialProfile, like?.fromUserId]);

  useEffect(() => {
    if (!open || !like?.fromUserId) return;
    let active = true;
    if (!initialProfile) {
      setLoading(true);
      ProfileApi.getMatching(like.fromUserId)
        .then((p) => {
          if (active) setProfile(p);
        })
        .catch((error) => {
          if (!active) return;
          setUnavailable(isNotFound(error));
          setProfile(null);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }
    MatchingApi.rosesRemaining()
      .then((r) => {
        if (active) setRosesRemaining(r.remaining);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open, like?.fromUserId, initialProfile]);

  if (!like) return null;
  if (!profile) {
    return (
      <ModalDialog open={open} onClose={onClose} label="Profile" className="max-w-lg">
        <div className="flex items-center gap-3 p-4">
          <div role="status" className="flex-1">
            {loading || profile === undefined ? <LoadingSpinner size="md" /> :
              unavailable ? 'This profile is no longer available.' : 'Could not load this profile. Please try again.'}
          </div>
          <button
            type="button"
            aria-label="Close profile"
            className={ICON_SECTION.modalHeader.button}
            data-track-exempt="disabled: pending telemetry web parity enablement for likes_you.close"
            onClick={onClose}
          >
            <X className={ICON_SECTION.modalHeader.icon} />
          </button>
        </div>
      </ModalDialog>
    );
  }

  const displayName = profile?.displayName || like.fromUserId;
  const candidate = toCandidateData(like, profile);
  const isRose = like.likeKind === 'ROSE';

  const executeLike = async (payload: {
    comment: string;
    likeTargetType: LikeTargetType;
    likeTargetRef?: string;
    likeKind: 'LIKE' | 'ROSE';
  }) => {
    const res = await MatchingApi.like({
      ...(like.swipePass && { viewPass: like.swipePass }),
      targetId: like.fromUserId,
      comment: payload.comment,
      likeTargetType: payload.likeTargetType,
      likeTargetRef: payload.likeTargetRef,
      likeKind: payload.likeKind,
      ...(like.introductionKey ? { introductionKey: like.introductionKey } : {}),
    });
    window.dispatchEvent(new CustomEvent('onehook:likes-updated'));
    onActed?.(like.fromUserId);
    if (res.matched) {
      showToast('You both chose each other. Confirming your conversation…', 'info');
      setComposer(null);
      onClose();
      const id = await confirmIntroduction(like.fromUserId);
      if (id) {
        showToast(`Your conversation with ${displayName} is ready.`, 'success');
        await onMatched?.(id);
      } else {
        showToast('No confirmed chat yet. Check your conversations for updates.', 'info');
      }
    } else {
      await refreshUserStateInStore();
      showToast('Like sent!', 'success');
      setComposer(null);
      onClose();
    }
  };

  const handleComposerSubmit = async (comment: string) => {
    if (!composer) return;
    const payload = {
      comment,
      likeTargetType: composer.target.type,
      likeTargetRef: composer.target.ref,
      likeKind: composer.kind === 'rose' ? ('ROSE' as const) : ('LIKE' as const),
    };
    const prompt = buildHookFormingPrompt('likeBack', userState, allowance, displayName, Boolean(controls));
    if (prompt) {
      setPendingSubmit(payload);
      setGuardPrompt(prompt);
      return;
    }
    await executeLike(payload);
  };

  const handleGuardConfirm = async (currentHook?: CurrentHookAction) => {
    if (!pendingSubmit) return;
    setGuardBusy(true);
    try {
      void currentHook;
      await executeLike(pendingSubmit);
      setGuardPrompt(null);
      setPendingSubmit(null);
    } catch (err) {
      showToast(errorMessage(err, 'Could not complete like back.'), 'error');
    } finally {
      setGuardBusy(false);
    }
  };

  const handlePass = async () => {
    try {
      await (like.swipePass ? MatchingApi.pass(like.fromUserId, undefined, like.swipePass) : MatchingApi.pass(like.fromUserId));
      window.dispatchEvent(new CustomEvent('onehook:likes-updated'));
      onActed?.(like.fromUserId);
      onClose();
    } catch {
      showToast('Could not pass right now. Please try again.', 'error');
    }
  };

  return (
    <>
      <ModalDialog open={open} onClose={onClose} labelledBy="liker-profile-title" className="max-w-lg">
        <div className="px-4 sm:px-5 py-3.5 border-b border-border flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h2 id="liker-profile-title" className="text-base font-bold text-text flex items-center gap-1.5 min-w-0">
              <span className="truncate min-w-0">{displayName}</span>
              {isRose && (
                <span className="shrink-0 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-500 text-[10px] font-bold">
                  <RoseIcon className={ICON_SECTION.section.badgeIcon} /> Rose
                </span>
              )}
            </h2>
            {like.distanceKm != null && (
              <p className="text-xs text-text-secondary flex items-center gap-1">
                <MapPin className={`${ICON_SECTION.section.badgeIcon} shrink-0`} /> {like.distanceKm} km away
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                setComposer({
                  target: { type: 'BIO', label: 'Profile', preview: profile?.bio },
                  kind: 'like',
                })
              }
              {...trackProps(UiElement.LIKES_YOU_LIKE_BACK)}
              className="h-8 px-3 rounded-full bg-accent text-bg text-xs font-semibold flex items-center gap-1 hover:opacity-90 cursor-pointer"
            >
              <Heart className={`${ICON_SECTION.toolbar.pillIcon} fill-current`} /> Like back
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close profile"
              // TODO(telemetry-parity): switch to UiElement.LIKES_YOU_CLOSE once enabled on web.
              data-track-exempt="disabled: pending telemetry web parity enablement for likes_you.close"
              className={ICON_SECTION.modalHeader.button}
            >
              <X className={ICON_SECTION.modalHeader.icon} />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {like.comment && (
            <div className="p-3.5 rounded-2xl border border-accent/40 bg-accent/5 space-y-1">
              <p className="text-[10px] uppercase tracking-widest font-bold text-accent flex items-center gap-1">
                <Sparkles className="w-3 h-3" /> Note on your {like.likeTargetType?.toLowerCase() ?? 'profile'}
              </p>
              <p className="text-sm italic text-text">&ldquo;{like.comment}&rdquo;</p>
            </div>
          )}

          <DiscoveryCard
            candidate={candidate}
            onPass={() => void handlePass()}
            onComment={(target) => setComposer({ target, kind: 'like' })}
            onRose={() =>
              setComposer({
                target: { type: 'BIO', label: 'Profile', preview: profile?.bio },
                kind: 'rose',
              })
            }
            rosesRemaining={rosesRemaining}
          />
        </div>
      </ModalDialog>

      {composer && (
        <CommentComposer
          targetName={displayName}
          target={composer.target}
          kind={composer.kind}
          onSubmit={handleComposerSubmit}
          onCancel={() => setComposer(null)}
        />
      )}

      <HookFormingGuardDialog
        prompt={guardPrompt}
        busy={guardBusy}
        onConfirm={(choice) => void handleGuardConfirm(choice)}
        onCancel={() => {
          setGuardPrompt(null);
          setPendingSubmit(null);
        }}
      />
    </>
  );
}
