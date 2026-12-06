// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IdentityApi } from '../api/identity';
import { SignupInAppNotice } from '../components/auth/SignupInAppNotice';
import { InvitationCard, invitationCardSvg } from '../features/profile/InvitationCard';
import { appRedeemLink, invitationLink, invitationMessage, isInviteCode, placesLine } from '../lib/invitation';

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

  it('the card shows the invitation, the features, the code and a QR', () => {
    const { container } = render(<InvitationCard content={content} />);
    const text = container.textContent ?? '';
    for (const s of ['PRIVATE INVITATION', 'invited.', 'Jamir saved you a place on OneHook.', 'One real connection at a time',
      'End-to-end encrypted', 'Members only', 'YOUR INVITE CODE', '2 of 3 places left', 'Scan to claim your place']) {
      expect(text).toContain(s);
    }
    expect(text.replace(/\s/g, '')).toContain(CODE);
    expect(container.querySelectorAll('svg svg').length).toBe(1);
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

  it('an expired invite says so and offers no claim', async () => {
    vi.spyOn(IdentityApi, 'validateInvite').mockRejectedValue(new Error('Invite is no longer valid'));
    render(
      <MemoryRouter initialEntries={[`/redeem?code=${CODE}`]}>
        <SignupInAppNotice />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('expired or been used up'));
    expect(screen.queryByRole('link', { name: 'Claim my place in the app' })).toBeNull();
    expect(screen.getByText('A OneHook member saved you a place on OneHook.')).toBeTruthy();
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
