// @vitest-environment jsdom
/**
 * A refused verification code at registration (lib/registration-code.ts, components/auth/RedeemInvite.tsx).
 * Identity RegisterPhone answers 400 with `OTP_INVALID`, `OTP_EXPIRED` or `OTP_ATTEMPTS_EXCEEDED`; the
 * person is told which, stays on the code step, and is pointed at retyping or a new code. Any other
 * failure (the generic "Invalid registration state.") is shown as before.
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
import { IdentityApi } from '../api/identity';
import { codeRefusal, codeRefusalReason } from '../lib/registration-code';

const PHONE = '+918130928886';

/** Identity's 400 as the SDK throws it. */
const refused = (code: string) =>
  Object.assign(new Error('UnknownError'), { code, error: 'refused', $metadata: { httpStatusCode: 400 } });

describe('codeRefusalReason / codeRefusal', () => {
  it('maps every Identity OTP code and nothing else', () => {
    expect(codeRefusalReason('OTP_INVALID')).toBe('invalid');
    expect(codeRefusalReason('OTP_EXPIRED')).toBe('expired');
    expect(codeRefusalReason('OTP_ATTEMPTS_EXCEEDED')).toBe('attempts_exceeded');
    expect(codeRefusalReason('INVITE_USED_UP')).toBeNull();
    expect(codeRefusalReason('BAD_REQUEST')).toBeNull();
    expect(codeRefusalReason(undefined)).toBeNull();
  });

  it('says why, and whether retyping can help', () => {
    expect(codeRefusal('invalid')).toEqual({ message: 'That code is incorrect.', retype: true });
    expect(codeRefusal('expired')).toEqual({ message: 'That code has expired. Request a new one.', retype: false });
    expect(codeRefusal('attempts_exceeded')).toEqual({ message: 'Too many attempts. Request a new code.', retype: false });
  });
});

describe('RedeemInvite with a refused code', () => {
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

  async function submitCode() {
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
    fireEvent.change(screen.getByLabelText(/invite code/i), { target: { value: 'OHK-1234-5678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Redeem Invite' }));
    fireEvent.change(await screen.findByLabelText(/phone number/i), { target: { value: PHONE } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Code' }));
    fireEvent.change(await screen.findByLabelText(/verification code/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
  }

  it('OTP_INVALID: says the code is incorrect and selects it for retyping', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(refused('OTP_INVALID'));
    await submitCode();
    expect((await screen.findAllByText('That code is incorrect.')).length).toBeGreaterThan(0);
    const input = screen.getByLabelText(/verification code/i) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value).toBe('123456');
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(6);
    // Still on the code step; the resend timer is left as it was.
    expect(screen.getByRole('button', { name: 'Create Account' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /resend code in/i })).toBeTruthy();
  });

  it.each([
    ['OTP_EXPIRED', 'That code has expired. Request a new one.'],
    ['OTP_ATTEMPTS_EXCEEDED', 'Too many attempts. Request a new code.'],
  ])('%s: says so and puts a new code one tap away', async (code, message) => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(refused(code));
    await submitCode();
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    const resend = screen.getByRole('button', { name: 'Resend verification code' }) as HTMLButtonElement;
    expect(resend.disabled).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(resend));
    expect((screen.getByLabelText(/verification code/i) as HTMLInputElement).value).toBe('');

    fireEvent.click(resend);
    await waitFor(() => expect(IdentityApi.requestPhoneOtp).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: /resend code in/i })).toBeTruthy();
    expect(screen.queryByText(message, { selector: 'form p' })).toBeNull();
  });

  it('any other refusal (no OTP code) is handled as before', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(
      Object.assign(new Error('Invalid registration state.'), { status: 400 })
    );
    await submitCode();
    expect((await screen.findAllByText('Invalid registration state.')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/That code|Too many attempts/)).toBeNull();
  });
});
