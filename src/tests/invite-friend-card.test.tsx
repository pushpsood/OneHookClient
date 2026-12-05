// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ToastProvider } from '../components/common/Toast';
import { IdentityApi } from '../api/identity';
import { InviteFriendCard, inviteBlockedText, inviteExpiryText } from '../features/profile/ProfileHubCards';

const now = Math.floor(Date.now() / 1000);
const DAY = 86_400;
const wrap = (node: ReactNode) => <ToastProvider>{node}</ToastProvider>;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Invite a friend (docs/invites.md)', () => {
  it('lists each valid invite with its status: used is green and has no share, expiring soon is red', async () => {
    vi.spyOn(IdentityApi, 'listMyInvites').mockResolvedValue({
      invites: [
        { inviteCode: 'SOON1234567890', expiresAt: now + 2 * DAY, maxUses: 3, usedCount: 1, status: 'EXPIRING_SOON' },
        { inviteCode: 'USED1234567890', expiresAt: now + 9 * DAY, maxUses: 1, usedCount: 1, status: 'USED' },
      ],
      allowance: { canGenerate: false, blockedReason: 'ACTIVE_INVITE', nextAvailableAt: now + 2 * DAY, usesPerInvite: 3, validityDays: 30, expiringSoonDays: 3 },
    } as never);
    const { container } = render(wrap(<InviteFriendCard userId="me" />));
    await screen.findByText('SOON1234567890');

    const soon = container.querySelector('[data-invite-status="EXPIRING_SOON"]')!;
    expect(soon.className).toMatch(/red/);
    expect(soon.textContent).toContain('1 of 3 used');
    expect(soon.textContent).toContain('Expiring soon');
    expect(soon.querySelectorAll('button')).toHaveLength(2);

    const used = container.querySelector('[data-invite-status="USED"]')!;
    expect(used.className).toMatch(/green/);
    expect(used.textContent).toContain('All 1 used');
    expect(used.querySelectorAll('button')).toHaveLength(0);

    expect(screen.queryByRole('button', { name: /Create this month/ })).toBeNull();
    expect(container.textContent).toContain('once this one is used up or expires');
    expect(container.textContent).toContain('Each lets 3 people join');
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
    await screen.findByText('NEW12345678901');
    expect(generate).toHaveBeenCalledWith('me');
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/0 of 5 used · Expires in 30 days/)).toBeTruthy();
  });

  it('explains the monthly limit with the date it opens', () => {
    const text = inviteBlockedText({ canGenerate: false, blockedReason: 'MONTHLY_LIMIT', nextAvailableAt: now + 5 * DAY, usesPerInvite: 1, validityDays: 30 });
    expect(text).toMatch(/^You've used this month's invite\. Your next one opens on /);
    expect(inviteExpiryText(now + 1, Date.now())).toBe('Expires tomorrow');
    expect(inviteExpiryText(now - 10, Date.now())).toBe('Expires today');
  });

  it('shows a retry when the list cannot load', async () => {
    vi.spyOn(IdentityApi, 'listMyInvites').mockRejectedValue(new Error('offline'));
    render(wrap(<InviteFriendCard userId="me" />));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("Couldn't load your invites"));
  });
});
