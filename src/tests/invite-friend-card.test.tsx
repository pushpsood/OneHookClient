// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ToastProvider } from '../components/common/Toast';
import { IdentityApi } from '../api/identity';
import {
  InviteFriendCard,
  inviteBlockedText,
  inviteExpiryText,
  inviteStackSummary,
  inviteUsageLine,
} from '../features/profile/ProfileHubCards';

// jsdom draws no images: the card PNG fails, so sharing falls back to copying the message.
vi.mock('../lib/invitation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/invitation')>()),
  svgToPng: () => Promise.reject(new Error('no canvas in jsdom')),
}));

// jsdom has no PointerEvent; without it fireEvent drops clientX/clientY.
if (typeof window.PointerEvent === 'undefined') {
  (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = class extends MouseEvent {} as typeof MouseEvent;
}

const now = Math.floor(Date.now() / 1000);
const DAY = 86_400;
const wrap = (node: ReactNode) => <ToastProvider>{node}</ToastProvider>;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Invite a friend (docs/invites.md)', () => {
  it('stacks the last invites newest first: one card on top, the rest browsable, used is green and has no share', async () => {
    vi.spyOn(IdentityApi, 'listMyInvites').mockResolvedValue({
      invites: [
        { inviteCode: 'SOON1234567890', expiresAt: now + 2 * DAY, maxUses: 3, usedCount: 1, status: 'EXPIRING_SOON' },
        { inviteCode: 'USED1234567890', expiresAt: now - 20 * DAY, maxUses: 1, usedCount: 1, status: 'USED' },
        { inviteCode: 'GONE1234567890', expiresAt: now - 50 * DAY, maxUses: 3, usedCount: 1, status: 'EXPIRED' },
      ],
      allowance: { canGenerate: false, blockedReason: 'ACTIVE_INVITE', nextAvailableAt: now + 2 * DAY, usesPerInvite: 3, validityDays: 30, expiringSoonDays: 3 },
    } as never);
    const { container } = render(wrap(<InviteFriendCard userId="me" inviterName="Asha Rao" />));
    const stack = await screen.findByRole('group', { name: 'Your last invites' });
    expect(screen.getByTestId('invites-summary').textContent).toBe('Last 3 invites: 3 joined · 2 missed · 2 places open');
    // The card the friend receives is previewed for the invite that still admits someone.
    expect(screen.getByRole('img', { name: /OneHook invitation from Asha\. Code SOON1234567890/ })).toBeTruthy();

    // Only the top card is rendered as content; the others peek behind it.
    expect(within(stack).getByRole('group', { name: 'Invite 1 of 3' })).toBeTruthy();
    expect(within(stack).queryByText('USED1234567890')).toBeNull();
    const soon = container.querySelector('[data-invite-status="EXPIRING_SOON"]')!;
    expect(soon.className).toMatch(/red/);
    expect(soon.textContent).toContain('1 joined · 2 left · Expires in');
    expect(soon.textContent).toContain('Expiring soon');
    expect(soon.querySelectorAll('button')).toHaveLength(2);
    expect(screen.getByText(/1 of 3 · swipe for older/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Newer invite' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Older invite' }));
    const used = container.querySelector('[data-invite-status="USED"]')!;
    expect(used.className).toMatch(/green/);
    expect(used.textContent).toContain('Joined');
    expect(used.querySelectorAll('button')).toHaveLength(0);

    // A swipe left moves to the older card behind.
    const surface = used.parentElement!;
    fireEvent.pointerDown(surface, { clientX: 200, clientY: 10 });
    fireEvent.pointerUp(surface, { clientX: 100, clientY: 14 });
    const gone = container.querySelector('[data-invite-status="EXPIRED"]')!;
    expect(gone.textContent).toContain('Expired');
    expect(gone.textContent).toMatch(/1 joined · 2 missed · Expired /);
    expect(gone.querySelectorAll('button')).toHaveLength(0);
    expect(screen.getByText(/3 of 3 · swipe for newer/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Older invite' }) as HTMLButtonElement).disabled).toBe(true);

    expect(screen.queryByRole('button', { name: /Create this month/ })).toBeNull();
    expect(container.textContent).toContain('once this one is used up or expires');
    expect(container.textContent).toContain('Each lets 3 people join');
  });

  it('puts the name on the invite by default; unchecked, the card says "A OneHook member" and the link has no from', async () => {
    vi.spyOn(IdentityApi, 'listMyInvites').mockResolvedValue({
      invites: [{ inviteCode: 'OPEN1234567890', expiresAt: now + 20 * DAY, maxUses: 1, usedCount: 0, status: 'ACTIVE' }],
      allowance: { canGenerate: false, blockedReason: 'ACTIVE_INVITE', usesPerInvite: 1, validityDays: 30, expiringSoonDays: 3 },
    } as never);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    render(wrap(<InviteFriendCard userId="me" inviterName="Asha Rao" />));
    const box = (await screen.findByRole('checkbox', { name: 'Show my name on the invite' })) as HTMLInputElement;
    expect(box.checked).toBe(true);
    // The click reports the state it turns to.
    expect(box.getAttribute('data-track-value')).toBe('off');
    await screen.findByRole('img', { name: /OneHook invitation from Asha\./ });
    expect(screen.getByTestId('invites-summary').textContent).toBe('Your invite: 0 joined · 0 missed · 1 place open');

    fireEvent.click(box);
    expect(box.checked).toBe(false);
    expect(screen.getByRole('img', { name: /OneHook invitation from A OneHook member\./ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Share/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const message = writeText.mock.calls[0][0] as string;
    expect(message).toContain('A OneHook member saved you a place.');
    expect(message).not.toContain('Asha');
    expect(message).not.toContain('from=');
  });

  it('summarises and words each state as iOS does', () => {
    const t = Date.now();
    const s = Math.floor(t / 1000);
    expect(inviteUsageLine({ inviteCode: 'x', expiresAt: s, maxUses: 3, usedCount: 3, status: 'USED' }, t)).toBe('All 3 joined');
    expect(inviteUsageLine({ inviteCode: 'x', expiresAt: s, maxUses: 1, usedCount: 1, status: 'USED' }, t)).toBe('Joined');
    expect(inviteUsageLine({ inviteCode: 'x', expiresAt: s + 4 * DAY + 60, maxUses: 5, usedCount: 2, status: 'ACTIVE' }, t)).toBe(
      '2 joined · 3 left · Expires in 4 days'
    );
    expect(
      inviteStackSummary([
        { inviteCode: 'a', expiresAt: s, maxUses: 3, usedCount: 2, status: 'EXPIRED' },
        { inviteCode: 'b', expiresAt: s, maxUses: 1, usedCount: 1, status: 'USED' },
      ])
    ).toBe('Last 2 invites: 3 joined · 1 missed');
  });

  it('creates the invite only when allowed, then reloads the list', async () => {
    const list = vi
      .spyOn(IdentityApi, 'listMyInvites')
      .mockResolvedValueOnce({ invites: [], allowance: { canGenerate: true, usesPerInvite: 5, validityDays: 30, expiringSoonDays: 3 } } as never)
      .mockResolvedValueOnce({
        invites: [{ inviteCode: 'NEW12345678901', expiresAt: now + 30 * DAY, maxUses: 5, usedCount: 0, status: 'ACTIVE' }],
        allowance: { canGenerate: false, blockedReason: 'ACTIVE_INVITE', usesPerInvite: 5, validityDays: 30, expiringSoonDays: 3 },
      } as never);
    const generate = vi.spyOn(IdentityApi, 'generateInvite').mockResolvedValue({ inviteCode: 'NEW12345678901' } as never);
    render(wrap(<InviteFriendCard userId="me" />));
    fireEvent.click(await screen.findByRole('button', { name: "Create this month's invite" }));
    await within(await screen.findByRole('group', { name: 'Your last invites' })).findByText('NEW12345678901');
    expect(generate).toHaveBeenCalledWith('me');
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/0 joined · 5 left · Expires in (29|30) days/)).toBeTruthy();
  });

  it('explains the monthly limit with the date it opens', () => {
    const text = inviteBlockedText({ canGenerate: false, blockedReason: 'MONTHLY_LIMIT', nextAvailableAt: now + 5 * DAY, usesPerInvite: 1, validityDays: 30 });
    expect(text).toMatch(/^You've used this month's invite\. Your next one opens on /);
    const t = Date.now();
    const s = Math.floor(t / 1000);
    expect(inviteExpiryText(s + 600, s * 1000)).toBe('Expires in under an hour');
    expect(inviteExpiryText(s + 5 * 3600, s * 1000)).toBe('Expires in 5 hours');
    expect(inviteExpiryText(s + 86_400 + 60, s * 1000)).toBe('Expires in 1 day');
    expect(inviteExpiryText(s + 4 * 86_400 + 60, s * 1000)).toBe('Expires in 4 days');
  });

  it('shows a retry when the list cannot load', async () => {
    vi.spyOn(IdentityApi, 'listMyInvites').mockRejectedValue(new Error('offline'));
    render(wrap(<InviteFriendCard userId="me" />));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("Couldn't load your invites"));
  });
});
