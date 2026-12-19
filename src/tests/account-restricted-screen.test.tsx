// @vitest-environment jsdom
/**
 * The restricted screen (components/auth/AccountRestricted.tsx, lib/account-restricted.ts; ban appeals,
 * OneHookBackend/docs/contracts/ban-appeals.md "Client screen"): the banned / suspended / ban-ledger variants with
 * the contract's exact texts, the appeal form (counter, 10 to 1000 characters), the open-appeal,
 * too-soon and last-decision states, "Delete my data" with its confirmation and done state, the expired
 * ticket (401 APPEAL_TICKET_INVALID: back through the code), NOT_RESTRICTED, and the no-ticket screen.
 * The variant follows `subjectKind` (the refusal's, then GetAppealStatus's), never the ticket.
 * Every press reports its catalog id.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const analytics = vi.hoisted(() => ({ screens: [] as string[] }));
vi.mock('../lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/analytics/analytics')>();
  return { ...actual, trackScreenView: (screen: string) => analytics.screens.push(screen) };
});

import { AccountRestricted } from '../components/auth/AccountRestricted';
import { AppealsApi } from '../api/appeals';
import { ApiError } from '../lib/api-client';
import {
  ACCOUNT_RESTRICTED_COPY as COPY,
  formatAppealDate,
  formatRestrictedUntil,
  type AccountRestriction,
} from '../lib/account-restricted';
import { uiInteractionFromTarget } from '../lib/analytics/uiTracking';

const TICKET = 'eyJ2IjoxfQ.bWFj';
const UNTIL = Date.UTC(2031, 2, 4, 15, 45);
const NEXT = Date.UTC(2031, 6, 9, 8, 0);

const banned: AccountRestriction = { state: 'BANNED', ticket: TICKET, subject: 'account', source: 'sign-in' };
const suspended: AccountRestriction = { state: 'SUSPENDED', until: UNTIL, ticket: TICKET, subject: 'account', source: 'sign-in' };
const ledger: AccountRestriction = { state: 'BANNED', ticket: TICKET, subject: 'ledger', source: 'registration' };

const standing = (over: Record<string, unknown> = {}) =>
  ({ state: 'BANNED', canAppeal: true, openAppeal: false, $metadata: {}, ...over }) as never;
const apiError = (status: number, code: string, details: Record<string, unknown> = {}) =>
  new ApiError('refused', status, code, { code, ...details });

let onVerify: ReturnType<typeof vi.fn<() => void>>;
let status: ReturnType<typeof vi.spyOn>;
let submit: ReturnType<typeof vi.spyOn>;
let deleteData: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  // jsdom has no <dialog>.showModal.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
});

beforeEach(() => {
  analytics.screens = [];
  onVerify = vi.fn<() => void>();
  status = vi.spyOn(AppealsApi, 'status').mockResolvedValue(standing());
  submit = vi.spyOn(AppealsApi, 'submit').mockResolvedValue({ appealId: 'a1', submittedAt: 1 } as never);
  deleteData = vi.spyOn(AppealsApi, 'deleteData').mockResolvedValue({ status: 'DELETION_SCHEDULED' } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function show(restriction: AccountRestriction) {
  render(
    <MemoryRouter>
      <AccountRestricted restriction={restriction} onVerify={onVerify} />
    </MemoryRouter>
  );
  await act(async () => undefined);
}

const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const typeAppeal = (text: string) => fireEvent.change(screen.getByLabelText(COPY.appealLabel), { target: { value: text } });
const sendButton = () => screen.getByRole('button', { name: COPY.sendAppeal }) as HTMLButtonElement;

describe('the variants and their texts', () => {
  it('banned: the contract title and body, the ACCOUNT_RESTRICTED screen view, and the standing read with the ticket', async () => {
    await show(banned);
    expect(heading()).toBe('Your account is banned');
    expect(
      screen.getByText(
        "You can't use OneHook while your account is banned. If you think this is a mistake, you can appeal and a moderator will review your case."
      )
    ).toBeTruthy();
    expect(analytics.screens).toEqual(['ACCOUNT_RESTRICTED']);
    expect(status).toHaveBeenCalledWith(TICKET);
  });

  it('suspended: says until when, in local time (from GetAppealStatus when it answers)', async () => {
    const later = UNTIL + 86_400_000;
    status.mockResolvedValue(standing({ state: 'SUSPENDED', until: later }));
    await show(suspended);
    expect(heading()).toBe('Your account is suspended');
    expect(
      screen.getByText(
        `You can't use OneHook until ${formatRestrictedUntil(later)}. If you think this is a mistake, you can appeal and a moderator will review your case.`
      )
    ).toBeTruthy();
  });

  it('ban ledger (no account): its own title and body, and no "Delete my data"', async () => {
    await show(ledger);
    expect(heading()).toBe("This number can't be used to join OneHook");
    expect(
      screen.getByText(
        "This phone number is linked to an account that was banned. If this isn't you, or you think this is a mistake, you can appeal."
      )
    ).toBeTruthy();
    expect(screen.getByTestId('appeal-form')).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.deleteData })).toBeNull();
  });
});

describe('without a ticket', () => {
  it('mid-session (signed out because of the restriction): "Verify your number", no appeal or delete, no call', async () => {
    await show({ state: 'SUSPENDED', until: UNTIL, subject: 'account', source: 'session' });
    expect(heading()).toBe(COPY.suspendedTitle);
    expect(screen.getByText(COPY.suspendedBody(formatRestrictedUntil(UNTIL)))).toBeTruthy();
    expect(status).not.toHaveBeenCalled();
    expect(screen.queryByTestId('appeal-form')).toBeNull();
    expect(screen.queryByRole('button', { name: COPY.deleteData })).toBeNull();
    const verify = screen.getByRole('button', { name: 'Verify your number' });
    expect(uiInteractionFromTarget(verify)).toMatchObject({ elementId: 'shared.error_recover', value: 'retry', context: 'ACCOUNT_RESTRICTED' });
    fireEvent.click(verify);
    expect(onVerify).toHaveBeenCalledTimes(1);
  });

  it('a sign-in refusal with no ticket (the backend could not sign one): "Verify your number again"', async () => {
    await show({ state: 'BANNED', subject: 'account', source: 'sign-in' });
    expect(heading()).toBe(COPY.bannedTitle);
    expect(status).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Verify your number again' }));
    expect(onVerify).toHaveBeenCalledTimes(1);
  });
});

describe('the appeal form', () => {
  it('counts characters (trimmed code points), and sends only 10 to 1000 of them', async () => {
    await show(banned);
    expect(screen.getByTestId('appeal-counter').textContent).toBe('0/1000');
    typeAppeal('  too short ');
    expect(screen.getByTestId('appeal-counter').textContent).toBe('9/1000');
    expect(sendButton().disabled).toBe(true);
    typeAppeal('🙂'.repeat(10));
    expect(screen.getByTestId('appeal-counter').textContent).toBe('10/1000');
    expect(sendButton().disabled).toBe(false);
    typeAppeal('x'.repeat(1001));
    expect(screen.getByTestId('appeal-counter').textContent).toBe('1001/1000');
    expect(sendButton().disabled).toBe(true);
    typeAppeal('x'.repeat(1000));
    expect(sendButton().disabled).toBe(false);
  });

  it('sends the trimmed text with the ticket and says it was sent; the button reports appeal_submit with the variant', async () => {
    await show(banned);
    typeAppeal('  This was not me, my phone was stolen.  ');
    expect(uiInteractionFromTarget(sendButton())).toMatchObject({
      elementId: 'account_restricted.appeal_submit',
      action: 'submit',
      value: 'banned',
    });
    await act(async () => fireEvent.click(sendButton()));
    expect(submit).toHaveBeenCalledWith(TICKET, 'This was not me, my phone was stolen.');
    expect(screen.getByTestId('appeal-sent').textContent).toBe(
      "Appeal sent. A moderator will review it. We'll let you know the outcome the next time you check here."
    );
    expect(screen.queryByTestId('appeal-form')).toBeNull();
  });

  it.each([
    [suspended, 'suspended'],
    [ledger, 'ledger'],
  ] as const)('reports the variant as the appeal_submit value (%#)', async (restriction, value) => {
    if (restriction.state === 'SUSPENDED') status.mockResolvedValue(standing({ state: 'SUSPENDED', until: UNTIL }));
    await show(restriction);
    typeAppeal('Please look at my case again.');
    expect(uiInteractionFromTarget(sendButton())).toMatchObject({ value });
  });

  it('409 APPEAL_OPEN: shows the open appeal instead', async () => {
    submit.mockRejectedValue(apiError(409, 'APPEAL_OPEN'));
    await show(banned);
    typeAppeal('Please look at my case again.');
    await act(async () => fireEvent.click(sendButton()));
    expect(screen.getByTestId('appeal-open').textContent).toBe('Your appeal is being reviewed.');
  });

  it('429 APPEAL_TOO_SOON: says when the next appeal can be sent (nextAppealAt)', async () => {
    submit.mockRejectedValue(apiError(429, 'APPEAL_TOO_SOON', { nextAppealAt: NEXT }));
    await show(banned);
    typeAppeal('Please look at my case again.');
    await act(async () => fireEvent.click(sendButton()));
    expect(screen.getByTestId('appeal-too-soon').textContent).toBe(`You can appeal again on ${formatAppealDate(NEXT)}.`);
  });

  it('400: the server says why, and the form stays', async () => {
    submit.mockRejectedValue(new ApiError('The appeal must be 10 to 1000 characters.', 400, 'BAD_REQUEST'));
    await show(banned);
    typeAppeal('Please look at my case again.');
    await act(async () => fireEvent.click(sendButton()));
    expect(screen.getByRole('alert').textContent).toBe('The appeal must be 10 to 1000 characters.');
    expect(screen.getByTestId('appeal-form')).toBeTruthy();
  });
});

describe('the appeal standing (GetAppealStatus)', () => {
  it('an open appeal: "Your appeal is being reviewed." and no form', async () => {
    status.mockResolvedValue(standing({ canAppeal: false, openAppeal: true }));
    await show(banned);
    expect(screen.getByTestId('appeal-open').textContent).toBe(COPY.appealOpen);
    expect(screen.queryByTestId('appeal-form')).toBeNull();
  });

  it('too soon after an UPHELD decision: the next date and the decision', async () => {
    status.mockResolvedValue(
      standing({ canAppeal: false, nextAppealAt: NEXT, lastDecision: 'UPHELD', lastDecidedAt: NEXT - 7 * 86_400_000 })
    );
    await show(banned);
    const box = screen.getByTestId('appeal-too-soon');
    expect(box.textContent).toContain('Your last appeal was reviewed and the decision was kept.');
    expect(box.textContent).toContain(`You can appeal again on ${formatAppealDate(NEXT)}.`);
    expect(screen.queryByTestId('appeal-form')).toBeNull();
  });

  it('too soon without an UPHELD decision: the date only', async () => {
    status.mockResolvedValue(standing({ canAppeal: false, nextAppealAt: NEXT }));
    await show(banned);
    expect(screen.getByTestId('appeal-too-soon').textContent).toBe(`You can appeal again on ${formatAppealDate(NEXT)}.`);
  });

  it('a failed read offers to try again', async () => {
    status.mockRejectedValueOnce(new ApiError('Network request failed', 0, 'NETWORK_ERROR'));
    await show(banned);
    expect(screen.getByText(COPY.loadFailed)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: COPY.tryAgain })));
    expect(status).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('appeal-form')).toBeTruthy();
  });
});

describe('"Delete my data"', () => {
  it('banned: the confirmation says the ban stays; confirming deletes and says so', async () => {
    await show(banned);
    const open = screen.getByRole('button', { name: 'Delete my data' });
    expect(uiInteractionFromTarget(open)).toMatchObject({ elementId: 'account_restricted.delete_data', action: 'tap' });
    fireEvent.click(open);
    const dialog = screen.getByTestId('delete-data-confirm');
    expect(dialog.textContent).toContain(
      "This deletes your profile, photos and messages. Your account stays banned: this phone number can't be used to join again."
    );
    const buttons = [...dialog.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Delete my data']);
    expect(uiInteractionFromTarget(buttons[0])).toMatchObject({ elementId: 'account_restricted.delete_data_confirm', action: 'dismiss' });
    expect(uiInteractionFromTarget(buttons[1])).toMatchObject({ elementId: 'account_restricted.delete_data_confirm', action: 'submit' });
    await act(async () => fireEvent.click(buttons[1]));
    expect(deleteData).toHaveBeenCalledWith(TICKET);
    expect(screen.getByTestId('delete-done').textContent).toBe('Your data is being deleted.');
    expect(screen.queryByTestId('appeal-form')).toBeNull();
  });

  it('suspended: the confirmation says it cannot be undone; Cancel deletes nothing', async () => {
    status.mockResolvedValue(standing({ state: 'SUSPENDED', until: UNTIL }));
    await show(suspended);
    fireEvent.click(screen.getByRole('button', { name: 'Delete my data' }));
    const dialog = screen.getByTestId('delete-data-confirm');
    expect(dialog.textContent).toContain("This deletes your profile, photos and messages. This can't be undone.");
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleteData).not.toHaveBeenCalled();
    expect(screen.queryByTestId('delete-done')).toBeNull();
  });

  it('GetAppealStatus subjectKind LEDGER: the ledger texts and no delete, whatever the refusal said', async () => {
    status.mockResolvedValue(standing({ subjectKind: 'LEDGER' }));
    await show({ ...banned, source: 'registration' });
    expect(heading()).toBe(COPY.ledgerTitle);
    expect(screen.getByTestId('appeal-form')).toBeTruthy();
    expect(screen.queryByRole('button', { name: COPY.deleteData })).toBeNull();
  });

  it('GetAppealStatus subjectKind USER: the account texts with "Delete my data", whatever the refusal said', async () => {
    status.mockResolvedValue(standing({ subjectKind: 'USER' }));
    await show(ledger);
    expect(heading()).toBe(COPY.bannedTitle);
    expect(screen.getByTestId('appeal-form')).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY.deleteData })).toBeTruthy();
  });

  it('GetAppealStatus without subjectKind (an older backend) keeps what the refusal said', async () => {
    await show(ledger);
    expect(heading()).toBe(COPY.ledgerTitle);
    cleanup();
    await show(banned);
    expect(heading()).toBe(COPY.bannedTitle);
    expect(screen.getByRole('button', { name: COPY.deleteData })).toBeTruthy();
  });

  it('409 NO_ACCOUNT: a ledger-only number after all (the ledger texts, no delete)', async () => {
    deleteData.mockRejectedValue(apiError(409, 'NO_ACCOUNT'));
    await show(banned);
    fireEvent.click(screen.getByRole('button', { name: 'Delete my data' }));
    const confirm = [...screen.getByTestId('delete-data-confirm').querySelectorAll('button')][1];
    await act(async () => fireEvent.click(confirm));
    expect(heading()).toBe(COPY.ledgerTitle);
    expect(screen.queryByRole('button', { name: 'Delete my data' })).toBeNull();
  });
});

describe('an expired ticket (401 APPEAL_TICKET_INVALID) and a lifted restriction', () => {
  const expired = () => apiError(401, 'APPEAL_TICKET_INVALID');

  it.each([
    ['the standing', () => status.mockRejectedValue(expired()), async () => undefined],
    [
      'the appeal',
      () => submit.mockRejectedValue(expired()),
      async () => {
        typeAppeal('Please look at my case again.');
        await act(async () => fireEvent.click(sendButton()));
      },
    ],
    [
      'the deletion',
      () => deleteData.mockRejectedValue(expired()),
      async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Delete my data' }));
        const confirm = [...screen.getByTestId('delete-data-confirm').querySelectorAll('button')][1];
        await act(async () => fireEvent.click(confirm));
      },
    ],
  ])('%s: back through the code ("Verify your number again")', async (_what, arrange, act2) => {
    arrange();
    await show(banned);
    await act2();
    expect(screen.getByTestId('ticket-expired').textContent).toBe(COPY.ticketExpired);
    expect(screen.queryByTestId('appeal-form')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete my data' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Verify your number again' }));
    expect(onVerify).toHaveBeenCalledTimes(1);
  });

  it('409 NOT_RESTRICTED: says so and offers to sign in', async () => {
    status.mockRejectedValue(apiError(409, 'NOT_RESTRICTED'));
    await show(banned);
    await waitFor(() => expect(screen.getByTestId('not-restricted').textContent).toBe(COPY.notRestricted));
    fireEvent.click(screen.getByRole('button', { name: COPY.signInAgain }));
    expect(onVerify).toHaveBeenCalledTimes(1);
  });
});
