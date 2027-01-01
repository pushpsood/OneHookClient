/**
 * Mapping the split profile (docs/chat-only-profiles.md §8.1, §9.2) onto what the UI renders.
 *
 * Every account has a CHAT profile (display name, avatar, birth date). A MATCHING profile exists only
 * once the member starts one (DRAFT) and becomes ACTIVE when they turn matching on. `GET /profile`
 * returns both for the owner; another member's chat profile is read with a State view pass and is
 * all a hook partner ever sees in chat.
 */
import type { ChatProfile, MatchingProfile, MyProfileResponse, UserProfile } from '../types';

/**
 * The signed-in member: chat fields over matching fields (the chat profile owns name and birth date;
 * the matching profile owns the optional birth time and place).
 */
export function toUserProfile(res: MyProfileResponse & Pick<UserProfile, 'privateSubmissions'>): UserProfile {
  const chat: ChatProfile = res.chat ?? ({ userId: '' } as ChatProfile);
  const matching: MatchingProfile | undefined = res.matching ?? undefined;
  const { status: matchingStatus, userId: _matchingUserId, ...matchingFields } = matching ?? ({} as MatchingProfile);
  void _matchingUserId;
  const userId = String(chat.userId || matching?.userId || '');
  const displayName = chat.displayName || matching?.displayName || '';
  const pictures = matching?.pictures ?? [];
  // A historical MATCHING verdict cannot fill in a missing CHAT avatar review, or vice versa.
  const verdicts = { ...matching?.fieldModerationStatus };
  delete verdicts.avatarKey;
  if (chat.avatarKey) delete verdicts[chat.avatarKey];
  for (const [key, value] of Object.entries(chat.fieldModerationStatus ?? {})) {
    if (!key.startsWith(`media/${userId}/matching/`)) verdicts[key] = value;
  }
  // Strip historical failed verdicts from removed content before rendering form badges.
  const media = new Set([...pictures, ...(matching?.videos ?? []), chat.avatarKey]);
  for (const [key, verdict] of Object.entries(verdicts)) {
    if (!media.has(key) && (verdict === 'REJECTED' || verdict === 'AI_GENERATED_IMAGE')) delete verdicts[key];
  }
  return {
    ...matchingFields,
    privateSubmissions: res.privateSubmissions?.filter(item => item.expiresAt * 1000 > Date.now()),
    userId,
    id: userId,
    displayName,
    name: displayName,
    avatarKey: chat.avatarKey || undefined,
    chatEditToken: (chat as ChatProfile & { editToken?: string }).editToken,
    chatProfileSaved: !!chat.displayName?.trim(),
    age: chat.age ?? matching?.age,
    // The chat profile owns the birth date; the optional birth time and place belong to the
    // matching profile (owner only) and are erased with it.
    birthDetails: chat.birthDetails,
    birthDateOnFile: chat.birthDateOnFile,
    birthTimePlace: matching?.birthTimePlace,
    pictures,
    photos: pictures,
    moderationStatus: matching ? matching.moderationStatus : chat.moderationStatus,
    chatModerationStatus: chat.moderationStatus,
    // Chat-owned fields (displayName, avatarKey) carry the chat profile's moderation state.
    fieldModerationStatus: verdicts,
    matchingStatus: matching ? (matchingStatus ?? 'DRAFT') : undefined,
    draftExpiresAt: matching?.draftExpiresAt,
    lastEditedAt: matching?.lastEditedAt,
  };
}

/** The member's own avatar for chrome (top bar, tab bar): the chat avatar, else the first picture. */
export function ownAvatar(user: Pick<UserProfile, 'avatarKey' | 'photos' | 'pictures'> | null | undefined): string | undefined {
  if (!user) return undefined;
  return user.avatarKey || user.photos?.[0] || user.pictures?.[0] || undefined;
}

/** A hook partner (or a request sender) as chat shows them: their chat profile only (E51, E66). */
export interface PartnerProfile {
  id: string;
  name: string;
  displayName?: string;
  avatarKey?: string;
  age?: number;
}

export function toPartnerProfile(p: ChatProfile, fallbackId: string): PartnerProfile {
  const id = String(p.userId || fallbackId);
  return {
    id,
    name: p.displayName || 'Your Match',
    displayName: p.displayName || undefined,
    avatarKey: p.avatarKey || undefined,
    age: p.age ?? undefined,
  };
}

/** The moderation map includes old media keys and positional prompt aliases. */
export function ownerModeration(user: UserProfile, uploading = false) {
  const fields = user.fieldModerationStatus ?? {};
  // Removed fields can keep old verdicts. Only a rejected main picture is retained.
  const keys = new Set([...(user.pictures?.length ? user.pictures : user.photos ?? []), ...(user.videos ?? [])]);
  for (const key of ['displayName', 'bio', 'work', 'education', 'hometown', 'currentLocation'] as const) {
    if (user[key]) keys.add(key);
  }
  const avatar = user.avatarKey ? fields[user.avatarKey] ?? fields.avatarKey : undefined;
  if (user.audioPrompt) keys.add(fields[user.audioPrompt] ? user.audioPrompt : 'audioPrompt');
  user.prompts?.forEach((prompt, index) => {
    const id = 'prompt:' + prompt.promptId;
    keys.add(fields[id] ? id : 'prompt:' + index);
    if (prompt.imageKey) keys.add(prompt.imageKey);
  });
  const current = [user.chatModerationStatus, user.moderationStatus, avatar]
    .map(s => s?.toUpperCase());
  if (current.some(s => s === 'REJECTED' || s === 'AI_GENERATED_IMAGE')) return 'REJECTED';
  if (uploading || [...current, ...Array.from(keys, key => fields[key]?.toUpperCase())].some(s => s?.includes('PENDING') || s === 'UNDER_REVIEW' || s === 'IN_REVIEW')) return 'PENDING_REVIEW';
  return user.moderationStatus ?? user.chatModerationStatus;
}
