// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IdentityApi } from '../api/identity';
import { SignupInAppNotice } from '../components/auth/SignupInAppNotice';
import { InvitationCard, invitationCardSvg } from '../features/profile/InvitationCard';
import {
  appRedeemLink,
  invitationLink,
  invitationMessage,
  inviteUnavailableCopy,
  inviteUnavailableReason,
  isInviteCode,
  placesLine,
} from '../lib/invitation';

const CODE = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';
const content = { code: CODE, inviterName: 'Jamir', expiresAt: Math.floor(Date.UTC(2027, 0, 4) / 1000), maxUses: 3, usedCount: 1 };

// The site header measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the shared invitation', () => {
  it('links to the redeem page with the code and who it is from', () => {
    const url = new URL(invitationLink(CODE, 'Jamir'));
    expect(url.origin + url.pathname).toBe('https://onehook.club/redeem');
    expect(url.searchParams.get('code')).toBe(CODE);
    expect(url.searchParams.get('from')).toBe('Jamir');
    expect(appRedeemLink(CODE)).toBe(`onehook://redeem?code=${CODE}`);
    expect(isInviteCode(CODE)).toBe(true);
    expect(isInviteCode('<script>')).toBe(false);
  });

  it('the message carries the privilege, the code, the deadline, the places and the link', () => {
    const text = invitationMessage(content, 'en-GB');
    expect(text).toContain("You're invited to OneHook");
    expect(text).toContain('Jamir saved you a place');
    expect(text).toContain(`Your invite code: ${CODE}`);
    expect(text).toContain('Valid until 4 Jan · 2 of 3 places left');
    expect(text).toContain('Claim your place: https://onehook.club/redeem?code=');
    expect(placesLine({ maxUses: 1, usedCount: 0 })).toBe('Reserved just for you');
    expect(placesLine({ maxUses: 3, usedCount: 2 })).toBe('Last place left');
  });

  it('the card prioritizes the personal invitation, the code and a large QR', () => {
    const { container } = render(<InvitationCard content={content} />);
    const text = container.textContent ?? '';
    for (const s of ['PRIVATE INVITATION', 'invited.', 'Jamir saved you a place on OneHook.', 'YOUR INVITE CODE', '2 of 3 places left', 'Scan to claim your place']) {
      expect(text).toContain(s);
    }
    expect(text.replace(/\s/g, '')).toContain(CODE);
    expect(container.querySelectorAll('svg svg').length).toBe(1);
    expect(text).not.toContain('Never lose a message');
    expect(Number(container.querySelector('svg svg')?.getAttribute('width'))).toBeGreaterThan(140);
    expect(invitationCardSvg(content)).toMatch(/^<svg[^>]*width="1080"[^>]*height="1350"/);
  });

  it('the redeem page opens on the invitation and hands the code to the app', async () => {
    vi.spyOn(IdentityApi, 'validateInvite').mockResolvedValue({ status: 'INVITE_VALID', usedCount: 1, maxUses: 3 } as never);
    render(
      <MemoryRouter initialEntries={[`/redeem?code=${CODE}&from=Jamir`]}>
        <SignupInAppNotice />
      </MemoryRouter>
    );
    expect(screen.getByRole('heading', { name: /invited/ })).toBeTruthy();
    expect(screen.getByText('Jamir saved you a place on OneHook.')).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/2 of 3 places left\. Claim it before/)).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Claim my place in the app' }).getAttribute('href')).toBe(`onehook://redeem?code=${CODE}`);
  });

  /** Identity's 400 for an unusable invite, as the SDK throws it. */
  const unusable = (code: string) =>
    Object.assign(new Error('UnknownError'), { code, error: 'unusable', $metadata: { httpStatusCode: 400 } });

  const openLink = (from = 'Jamir') =>
    render(
      <MemoryRouter initialEntries={[`/redeem?code=${CODE}${from ? `&from=${from}` : ''}`]}>
        <SignupInAppNotice />
      </MemoryRouter>
    );

  it.each([
    ['INVITE_USED_UP', 'This invite has already been redeemed', 'Already redeemed', 'Every place on it has been claimed. Ask Jamir for a new invite.'],
    ['INVITE_EXPIRED', 'This invite has expired', 'Expired', 'Invites work for a limited time. Ask Jamir for a new one.'],
    ['INVITE_REVOKED', 'This invite is no longer active', 'No longer active', 'It was withdrawn. Ask Jamir for a new one.'],
    ['INVITE_NOT_FOUND', 'This invite is no longer valid', 'No longer valid', 'It has expired or was withdrawn. Ask Jamir for a new one.'],
  ])('%s: the invitation says so, and the claim button gives way to the status', async (code, title, badge, detail) => {
    vi.spyOn(IdentityApi, 'validateInvite').mockRejectedValue(unusable(code));
    openLink();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title));
    expect(screen.getByRole('status').textContent).toBe(badge);
    expect(screen.getByText(detail)).toBeTruthy();
    expect(screen.getByText('Jamir invited you to OneHook.')).toBeTruthy();
    expect(screen.getByText('Invitation unavailable')).toBeTruthy();
    // Nothing to claim: no claim button, no code to copy, no "saved you a place", no places left.
    expect(screen.queryByRole('link', { name: 'Claim my place in the app' })).toBeNull();
    expect(screen.queryByRole('button', { name: /copy code/i })).toBeNull();
    expect(screen.queryByText(/saved you a place/)).toBeNull();
    expect(screen.queryByText(/open this link again/)).toBeNull();
  });

  it('without the sender\'s name it says who in general', async () => {
    vi.spyOn(IdentityApi, 'validateInvite').mockRejectedValue(unusable('INVITE_EXPIRED'));
    openLink('');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Expired'));
    expect(screen.getByText('Invites work for a limited time. Ask the member who invited you for a new one.')).toBeTruthy();
    expect(screen.queryByText(/invited you to OneHook\./)).toBeNull();
  });

  it('while the invite is checked no claim button shows', () => {
    vi.spyOn(IdentityApi, 'validateInvite').mockReturnValue(new Promise(() => {}) as never);
    openLink();
    expect(screen.getByRole('status').textContent).toContain('Checking your invite');
    expect(screen.queryByRole('link', { name: 'Claim my place in the app' })).toBeNull();
  });

  it('when the invite cannot be checked (offline, a server fault) the claim stays: the app checks again', async () => {
    vi.spyOn(IdentityApi, 'validateInvite').mockRejectedValue(new TypeError('Failed to fetch'));
    openLink();
    await waitFor(() => expect(screen.getByRole('link', { name: 'Claim my place in the app' })).toBeTruthy());
    expect(screen.getByText('Jamir saved you a place on OneHook.')).toBeTruthy();
    expect(screen.queryByText('Invitation unavailable')).toBeNull();
  });

  it('without a code the page is the plain notice', () => {
    render(
      <MemoryRouter initialEntries={['/redeem']}>
        <SignupInAppNotice />
      </MemoryRouter>
    );
    expect(screen.getByText('New accounts are created in the OneHook app')).toBeTruthy();
  });
});

describe('an unusable invite code typed or pasted', () => {
  it('maps every Identity code and nothing else', () => {
    expect(inviteUnavailableReason('INVITE_USED_UP')).toBe('used_up');
    expect(inviteUnavailableReason('INVITE_EXPIRED')).toBe('expired');
    expect(inviteUnavailableReason('INVITE_REVOKED')).toBe('revoked');
    expect(inviteUnavailableReason('INVITE_NOT_FOUND')).toBe('not_found');
    expect(inviteUnavailableReason('BAD_REQUEST')).toBeNull();
    expect(inviteUnavailableReason(undefined)).toBeNull();
  });

  it('an unknown typed code may be mistyped', () => {
    expect(inviteUnavailableCopy('not_found', 'code')).toEqual({
      badge: 'Not found',
      title: 'We couldn\u2019t find this invite code',
      detail: 'Check that you copied all of it (capitals matter), or ask the member who invited you for a new one.',
    });
    expect(inviteUnavailableCopy('used_up', 'code').title).toBe('This invite has already been redeemed');
  });
});
