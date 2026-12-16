/**
 * The shared invitation (docs/invites.md in OneHookBackend): the link, the message and the card content.
 * The same words and features as the iOS card (OneHookPlatform ios/OneHook/Features/Share/InvitationCard.swift).
 */

export const REDEEM_URL = 'https://onehook.club/redeem';
/** The app's own link (iOS `onehook://redeem?code=…`): opens redemption with the code filled in. */
export const APP_REDEEM_URL = 'onehook://redeem';

/** Identity's invite code shape (`INVITE_CODE_REGEX`). */
export const INVITE_CODE_PATTERN = /^[A-Za-z0-9_-]{10,60}$/;

export function isInviteCode(code: string | null | undefined): code is string {
  return typeof code === 'string' && INVITE_CODE_PATTERN.test(code);
}

export interface InvitationContent {
  code: string;
  /** The inviting member's first name; empty (or hidden by the sharer) → "A OneHook member". */
  inviterName: string;
  /** Epoch seconds. */
  expiresAt: number;
  maxUses: number;
  usedCount: number;
}

export const INVITATION_FEATURES: ReadonlyArray<{ title: string; detail: string }> = [
  { title: 'One real connection at a time', detail: 'No endless swiping, no ghosting' },
  { title: 'End-to-end encrypted', detail: 'Chats, calls, photos and voice notes' },
  { title: 'Never lose a message', detail: 'Your history returns on any device' },
  { title: 'Members only', detail: 'Everyone here was invited by a member' },
];

export function inviterOf(content: Pick<InvitationContent, 'inviterName'>): string {
  const name = content.inviterName.trim();
  return name || 'A OneHook member';
}

/** `https://onehook.club/redeem?code=…&from=…` (the web page offers to open the app). */
export function invitationLink(code: string, inviterName?: string): string {
  const url = new URL(REDEEM_URL);
  url.searchParams.set('code', code);
  const from = inviterName?.trim();
  if (from) url.searchParams.set('from', from.slice(0, 40));
  return url.toString();
}

export function appRedeemLink(code: string): string {
  return `${APP_REDEEM_URL}?code=${encodeURIComponent(code)}`;
}

export function validUntil(expiresAt: number, locale?: string): string {
  return `Valid until ${new Date(expiresAt * 1000).toLocaleDateString(locale, { day: 'numeric', month: 'short' })}`;
}

/** "Reserved just for you", "Last place left" or "2 of 3 places left". */
export function placesLine(content: Pick<InvitationContent, 'maxUses' | 'usedCount'>): string {
  if (content.maxUses <= 1) return 'Reserved just for you';
  const left = Math.max(0, content.maxUses - content.usedCount);
  return left === 1 ? 'Last place left' : `${left} of ${content.maxUses} places left`;
}

/** The message shared with the card. */
export function invitationMessage(content: InvitationContent, locale?: string): string {
  return [
    "You're invited to OneHook ✨",
    `${inviterOf(content)} saved you a place. OneHook is invite-only: one real connection at a time, end-to-end encrypted.`,
    '',
    `Your invite code: ${content.code}`,
    `${validUntil(content.expiresAt, locale)} · ${placesLine(content)}`,
    `Claim your place: ${invitationLink(content.code, content.inviterName)}`,
  ].join('\n');
}

/** The card as a PNG (1080×1350) from its SVG markup, for Web Share / download. */
export async function svgToPng(svg: string, width = 1080, height = 1350): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not draw the invitation card'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not draw the invitation card');
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not draw the invitation card'))), 'image/png')
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Why an invite cannot admit anyone: Identity's 400 `code` on ValidateInvite / RegisterPhone
 * (docs/invites.md in OneHookBackend). The same words as the apps (iOS `InviteUnavailable`).
 */
export type InviteUnavailableReason = 'not_found' | 'expired' | 'used_up' | 'revoked' | 'phone_mismatch';

const UNAVAILABLE_CODES: Record<string, InviteUnavailableReason> = {
  INVITE_NOT_FOUND: 'not_found',
  INVITE_EXPIRED: 'expired',
  INVITE_USED_UP: 'used_up',
  INVITE_REVOKED: 'revoked',
  // RegisterPhone only, after the code: a phone-bound invite used with another number. Which number it
  // is bound to is never said (ValidateInvite's `phoneBound` warns up front).
  INVITE_PHONE_MISMATCH: 'phone_mismatch',
};

/** The reason for an error `code`, or null when the error is not about the invite (network, server). */
export function inviteUnavailableReason(code: string | undefined): InviteUnavailableReason | null {
  return (code && UNAVAILABLE_CODES[code]) || null;
}

export interface InviteUnavailableCopy {
  /** The short status that takes the claim button's place ("Already redeemed"). */
  badge: string;
  title: string;
  detail: string;
}

/**
 * What to tell the person. `source`: `link` (they opened a shared invitation: an unknown code there is
 * one that expired and was removed) or `code` (they typed or pasted it: it may be mistyped).
 * `inviter`: who sent it, when known.
 */
export function inviteUnavailableCopy(
  reason: InviteUnavailableReason,
  source: 'link' | 'code',
  inviter?: string
): InviteUnavailableCopy {
  const who = inviter?.trim() || 'the member who invited you';
  switch (reason) {
    case 'used_up':
      return {
        badge: 'Already redeemed',
        title: 'This invite has already been redeemed',
        detail: `Every place on it has been claimed. Ask ${who} for a new invite.`,
      };
    case 'expired':
      return {
        badge: 'Expired',
        title: 'This invite has expired',
        detail: `Invites work for a limited time. Ask ${who} for a new one.`,
      };
    case 'revoked':
      return {
        badge: 'No longer active',
        title: 'This invite is no longer active',
        detail: `It was withdrawn. Ask ${who} for a new one.`,
      };
    case 'phone_mismatch':
      return {
        badge: 'Different number',
        title: 'This invite was sent to a different number',
        detail: `Use the number it was sent to, or ask ${who} for a new invite.`,
      };
    case 'not_found':
      return source === 'link'
        ? {
            badge: 'No longer valid',
            title: 'This invite is no longer valid',
            detail: `It has expired or was withdrawn. Ask ${who} for a new one.`,
          }
        : {
            badge: 'Not found',
            title: 'We couldn\u2019t find this invite code',
            detail: 'Check that you copied all of it (capitals matter), or ask the member who invited you for a new one.',
          };
  }
}

/** Shown after a valid invite that works only for the number it was sent to (ValidateInvite `phoneBound`). */
export const PHONE_BOUND_INVITE_NOTE = 'This invite works only with the number it was sent to.';

/** ValidateInvite's `phoneBound`, read defensively (the installed SDK may not type it). */
export function invitePhoneBound(response: unknown): boolean {
  return Boolean(response && typeof response === 'object' && (response as { phoneBound?: unknown }).phoneBound === true);
}
