// @vitest-environment jsdom
/**
 * Registration shows the server's text, never the SDK's "UnknownError" (components/auth/RedeemInvite.tsx,
 * lib/api-errors.ts `errorMessage`). The generated client leaves `message` as "UnknownError" and puts
 * the body's human text in `error`; with neither, each step says its own fallback. Coded refusals
 * (OTP_*, INVITE_*) keep their own copy.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../api/sdk-client', () => ({ sdkClient: {} }));
vi.mock('../config/signup.config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/signup.config')>()),
  WEB_SIGNUP_ENABLED: true,
}));

import { ToastProvider } from '../components/common/Toast';
import { RedeemInvite } from '../components/auth/RedeemInvite';
import { signInFailureMessage } from '../components/auth/Login';
import { IdentityApi } from '../api/identity';
import { errorMessage } from '../lib/api-errors';

const PHONE = '+918130928886';

/** An error as the generated SDK throws it: name and message "UnknownError", body fields copied on. */
function sdkError(body: Record<string, unknown> = {}, status = 400) {
  const err = Object.assign(new Error('UnknownError'), body, { $metadata: { httpStatusCode: status } });
  err.name = 'UnknownError';
  return err;
}

describe('errorMessage', () => {
  it("reads an SDK error's `error`", () => {
    expect(errorMessage(sdkError({ error: 'Invalid registration state.' }), 'fallback')).toBe(
      'Invalid registration state.'
    );
  });

  it('uses the fallback when the SDK error carries no text', () => {
    expect(errorMessage(sdkError(), 'fallback')).toBe('fallback');
    expect(errorMessage(sdkError({ error: '  ' }), 'fallback')).toBe('fallback');
  });

  it('never returns "UnknownError", whichever field holds it', () => {
    expect(errorMessage(sdkError({ error: 'UnknownError' }), 'fallback')).toBe('fallback');
    expect(errorMessage({ message: 'UnknownError' }, 'fallback')).toBe('fallback');
  });

  it("keeps a plain error's message, and the fallback for anything else", () => {
    expect(errorMessage(new Error('Network down'), 'fallback')).toBe('Network down');
    expect(errorMessage('oops', 'fallback')).toBe('fallback');
    expect(errorMessage(null, 'fallback')).toBe('fallback');
  });
});

describe('signInFailureMessage', () => {
  it("shows an SDK error's text, or the fallback, never \"UnknownError\"", () => {
    expect(signInFailureMessage(sdkError({ error: 'Too many requests.' }, 429), 'Sign in failed.')).toBe(
      'Too many requests.'
    );
    expect(signInFailureMessage(sdkError(), 'Sign in failed.')).toBe('Sign in failed.');
  });
});

describe('RedeemInvite error text', () => {
  beforeAll(() => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    if (typeof globalThis.CSS === 'undefined') {
      (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = { escape: (s: string) => s };
    } else if (typeof globalThis.CSS.escape !== 'function') {
      globalThis.CSS.escape = (s: string) => s;
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(IdentityApi, 'validateInvite').mockResolvedValue({} as never);
    vi.spyOn(IdentityApi, 'requestPhoneOtp').mockResolvedValue({} as never);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function renderFlow() {
    render(
      <MemoryRouter initialEntries={['/redeem']}>
        <ToastProvider>
          <Routes>
            <Route path="/redeem" element={<RedeemInvite />} />
            <Route path="/login" element={<p>login screen</p>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    );
  }

  function submitInvite() {
    fireEvent.change(screen.getByLabelText(/invite code/i), { target: { value: 'OHK-1234-5678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Redeem Invite' }));
  }

  async function submitPhone() {
    submitInvite();
    fireEvent.change(await screen.findByLabelText(/phone number/i), { target: { value: PHONE } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Code' }));
  }

  async function submitCode() {
    await submitPhone();
    fireEvent.change(await screen.findByLabelText(/verification code/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
  }

  const noUnknownError = () => expect(screen.queryByText(/UnknownError/)).toBeNull();

  it('register: shows the server text of an SDK error', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(sdkError({ error: 'Invalid registration state.' }));
    renderFlow();
    await submitCode();
    expect((await screen.findAllByText('Invalid registration state.')).length).toBeGreaterThan(0);
    noUnknownError();
  });

  it('register: shows the fallback when the SDK error has no text', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(sdkError({}, 500));
    renderFlow();
    await submitCode();
    expect((await screen.findAllByText('Registration failed. Please try again.')).length).toBeGreaterThan(0);
    noUnknownError();
  });

  it('register: an OTP code keeps its own copy', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(sdkError({ code: 'OTP_INVALID', error: 'refused' }));
    renderFlow();
    await submitCode();
    expect((await screen.findAllByText('That code is incorrect.')).length).toBeGreaterThan(0);
    expect(screen.queryByText('refused')).toBeNull();
  });

  it('invite: shows the server text, the fallback, or the INVITE_* copy', async () => {
    const validate = vi.spyOn(IdentityApi, 'validateInvite');
    validate.mockRejectedValueOnce(sdkError({ error: 'Slow down.' }, 429));
    renderFlow();
    submitInvite();
    expect((await screen.findAllByText('Slow down.')).length).toBeGreaterThan(0);
    noUnknownError();

    validate.mockRejectedValueOnce(sdkError({}, 500));
    fireEvent.click(screen.getByRole('button', { name: 'Redeem Invite' }));
    expect((await screen.findAllByText('Invalid or expired invite code')).length).toBeGreaterThan(0);
    noUnknownError();

    validate.mockRejectedValueOnce(sdkError({ code: 'INVITE_EXPIRED', error: 'gone' }, 410));
    fireEvent.click(screen.getByRole('button', { name: 'Redeem Invite' }));
    expect((await screen.findAllByText(/This invite has expired/)).length).toBeGreaterThan(0);
    expect(screen.queryByText('gone')).toBeNull();
  });

  it('request code: shows the server text (e.g. a rate limit), or the fallback', async () => {
    const request = vi.spyOn(IdentityApi, 'requestPhoneOtp');
    request.mockRejectedValueOnce(sdkError({ error: 'Too many code requests. Try again in a few minutes.' }, 429));
    renderFlow();
    await submitPhone();
    expect((await screen.findAllByText('Too many code requests. Try again in a few minutes.')).length).toBeGreaterThan(0);
    noUnknownError();

    request.mockRejectedValueOnce(sdkError({}, 500));
    fireEvent.click(screen.getByRole('button', { name: 'Send Code' }));
    expect((await screen.findAllByText('Could not send verification code')).length).toBeGreaterThan(0);
    noUnknownError();
  });

  it('resend: shows the server text of an SDK error', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(sdkError({ code: 'OTP_EXPIRED', error: 'expired' }));
    renderFlow();
    await submitCode();
    const resend = (await screen.findByRole('button', { name: 'Resend verification code' })) as HTMLButtonElement;
    await waitFor(() => expect(resend.disabled).toBe(false));
    vi.mocked(IdentityApi.requestPhoneOtp).mockRejectedValueOnce(sdkError({ error: 'Too many code requests.' }, 429));
    fireEvent.click(resend);
    expect((await screen.findAllByText('Too many code requests.')).length).toBeGreaterThan(0);
    noUnknownError();
  });
});
