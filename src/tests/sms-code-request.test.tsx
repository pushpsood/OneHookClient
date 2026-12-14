// @vitest-environment jsdom
/**
 * Why a code can't be sent (lib/sms-code-request.ts), on every screen that sends one:
 * registration (RedeemInvite: Send Code and Resend), sign-in (Login: Sign in and Resend; password
 * reset), phone change (Account settings) and the email-code requests (WAF block only).
 *
 * HTTP APIs answer `{error, code, retryAt?}` (SMS_COUNTRY_NOT_SUPPORTED 400, OTP_RATE_LIMITED and
 * SMS_TEMPORARILY_UNAVAILABLE 429 with `retryAt`; a WAF block 429 RATE_LIMITED). Cognito sign-in carries
 * the code in the trigger's message ("DefineAuthChallenge failed with error OTP_RATE_LIMITED:<s>."), and
 * a Cognito WAF block is a ForbiddenException / WAFFilteredException / 403. Phone fields open on +91 and
 * say so as soon as another country is picked. After a refusal with `retryAt`, Send/Resend stay disabled
 * until then.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';

vi.mock('../api/sdk-client', () => ({ sdkClient: {} }));
vi.mock('../config/signup.config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/signup.config')>()),
  WEB_SIGNUP_ENABLED: true,
}));
vi.mock('../lib/local-dev', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/local-dev')>()),
  isLocalDevHost: () => false,
}));
vi.mock('../components/profile/PasskeysSection', () => ({ PasskeysSection: () => null }));

import { ToastProvider } from '../components/common/Toast';
import { RedeemInvite } from '../components/auth/RedeemInvite';
import { Login, codeRequestFailureMessage, signInFailureMessage } from '../components/auth/Login';
import { AccountSettingsCard } from '../components/profile/AccountSettingsCard';
import { AuthSetupWizard } from '../components/auth/AuthSetupWizard';
import { PhoneNumberInput } from '../components/common/PhoneNumberInput';
import { IdentityApi } from '../api/identity';
import { ApiError } from '../lib/api-client';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import { formatRetryTime } from '../lib/existing-account';
import { defaultCountry } from '../lib/phone-numbers';
import {
  SMS_CODE_COPY,
  emailCodeBlockedMessage,
  sendLockFor,
  sendLocked,
  smsCodeRefusal,
} from '../lib/sms-code-request';
import type { UserProfile } from '../types';

const PHONE = '+918130928886';
const WAF_TEXT = 'Too many requests. Try again in a few minutes.';

/** An HTTP API error as the generated SDK throws it: body fields copied on, placeholder message. */
function sdkError(status: number, body: Record<string, unknown>) {
  const err = Object.assign(new Error('UnknownError'), body, { $metadata: { httpStatusCode: status } });
  err.name = 'UnknownError';
  return err;
}

/** A Cognito trigger refusal as Amplify throws it. */
function cognitoError(message: string, name = 'UserLambdaValidationException') {
  return Object.assign(new Error(message), { name });
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
/** The time sentence for `retryAt`, formatted the way the screens do. */
const at = (retryAt: number) => formatRetryTime(new Date(retryAt * 1000), new Date());

/** Every code, in both shapes, with the copy it shows. `retryAt` ten minutes ahead. */
function cases() {
  const retryAt = nowSeconds() + 600;
  return {
    retryAt,
    http: [
      ['SMS_COUNTRY_NOT_SUPPORTED', sdkError(400, { error: 'x', code: 'SMS_COUNTRY_NOT_SUPPORTED' }), SMS_CODE_COPY.countryNotSupported],
      ['OTP_RATE_LIMITED', sdkError(429, { error: 'x', code: 'OTP_RATE_LIMITED', retryAt }), SMS_CODE_COPY.rateLimitedUntil(at(retryAt))],
      [
        'SMS_TEMPORARILY_UNAVAILABLE',
        sdkError(429, { error: 'x', code: 'SMS_TEMPORARILY_UNAVAILABLE', retryAt }),
        SMS_CODE_COPY.temporarilyUnavailableUntil(at(retryAt)),
      ],
      ['RATE_LIMITED (WAF)', sdkError(429, { error: WAF_TEXT, code: 'RATE_LIMITED' }), SMS_CODE_COPY.blocked],
    ] as [string, Error, string][],
    cognito: [
      ['SMS_COUNTRY_NOT_SUPPORTED', cognitoError('DefineAuthChallenge failed with error SMS_COUNTRY_NOT_SUPPORTED.'), SMS_CODE_COPY.countryNotSupported],
      ['OTP_RATE_LIMITED', cognitoError(`DefineAuthChallenge failed with error OTP_RATE_LIMITED:${retryAt}.`), SMS_CODE_COPY.rateLimitedUntil(at(retryAt))],
      [
        'SMS_TEMPORARILY_UNAVAILABLE',
        cognitoError(`CreateAuthChallenge failed with error SMS_TEMPORARILY_UNAVAILABLE:${retryAt}.`),
        SMS_CODE_COPY.temporarilyUnavailableUntil(at(retryAt)),
      ],
      [
        'SMS_COUNTRY_NOT_SUPPORTED from VerifyAuthChallengeResponse',
        cognitoError('VerifyAuthChallengeResponse failed with error SMS_COUNTRY_NOT_SUPPORTED.'),
        SMS_CODE_COPY.countryNotSupported,
      ],
      [
        'OTP_RATE_LIMITED from VerifyAuthChallengeResponse',
        cognitoError(`VerifyAuthChallengeResponse failed with error OTP_RATE_LIMITED:${retryAt}.`),
        SMS_CODE_COPY.rateLimitedUntil(at(retryAt)),
      ],
      ['WAF ForbiddenException', cognitoError('Request not allowed due to WAF block.', 'ForbiddenException'), SMS_CODE_COPY.blocked],
    ] as [string, Error, string][],
  };
}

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
  if (typeof window.localStorage?.getItem !== 'function') {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i: number) => Array.from(mem.keys())[i] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Timers that run in real time and can also be moved forward (Date included). */
const fakeTime = () => vi.useFakeTimers({ shouldAdvanceTime: true });
const advance = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

describe('smsCodeRefusal', () => {
  const now = new Date();
  const ahead = Math.floor(now.getTime() / 1000) + 3600;
  const time = formatRetryTime(new Date(ahead * 1000), now);

  it('reads every HTTP code, with the time when it is ahead', () => {
    expect(smsCodeRefusal(sdkError(400, { code: 'SMS_COUNTRY_NOT_SUPPORTED' }), { now })).toEqual({
      reason: 'country_not_supported',
      message: 'We can only send codes to Indian (+91) numbers right now.',
    });
    expect(smsCodeRefusal(sdkError(429, { code: 'OTP_RATE_LIMITED', retryAt: ahead }), { now })).toEqual({
      reason: 'rate_limited',
      message: `Too many codes for this number. You can request another after ${time}.`,
      retryAt: ahead,
    });
    expect(smsCodeRefusal(sdkError(429, { code: 'SMS_TEMPORARILY_UNAVAILABLE', retryAt: ahead }), { now })).toEqual({
      reason: 'temporarily_unavailable',
      message: `We can\u2019t send codes right now. Please try again after ${time}.`,
      retryAt: ahead,
    });
    expect(smsCodeRefusal(sdkError(429, { error: WAF_TEXT, code: 'RATE_LIMITED' }), { now })).toEqual({
      reason: 'blocked',
      message: 'Too many attempts. Please try again in a few minutes.',
    });
  });

  it('drops the time sentence when retryAt is missing, past or unreadable', () => {
    const past = Math.floor(now.getTime() / 1000) - 60;
    for (const retryAt of [undefined, past, 'soon', 0]) {
      expect(smsCodeRefusal(sdkError(429, { code: 'OTP_RATE_LIMITED', retryAt }), { now })).toEqual({
        reason: 'rate_limited',
        message: 'Too many codes for this number.',
      });
      expect(smsCodeRefusal(sdkError(429, { code: 'SMS_TEMPORARILY_UNAVAILABLE', retryAt }), { now })).toEqual({
        reason: 'temporarily_unavailable',
        message: 'We can\u2019t send codes right now.',
      });
    }
  });

  it('reads a numeric-string retryAt, and the body kept on an ApiError', () => {
    expect(smsCodeRefusal(sdkError(429, { code: 'OTP_RATE_LIMITED', retryAt: String(ahead) }), { now })?.retryAt).toBe(ahead);
    const wrapped = new ApiError('Request failed', 429, undefined, { code: 'OTP_RATE_LIMITED', retryAt: ahead });
    expect(smsCodeRefusal(wrapped, { now })?.message).toBe(SMS_CODE_COPY.rateLimitedUntil(time));
  });

  it('reads the Cognito trigger message, bare or with the time, also wrapped by Amplify', () => {
    expect(smsCodeRefusal(cognitoError('DefineAuthChallenge failed with error SMS_COUNTRY_NOT_SUPPORTED.'), { now })?.reason).toBe(
      'country_not_supported'
    );
    expect(smsCodeRefusal(cognitoError(`DefineAuthChallenge failed with error OTP_RATE_LIMITED:${ahead}.`), { now })).toEqual({
      reason: 'rate_limited',
      message: SMS_CODE_COPY.rateLimitedUntil(time),
      retryAt: ahead,
    });
    expect(smsCodeRefusal(cognitoError('DefineAuthChallenge failed with error OTP_RATE_LIMITED.'), { now })?.message).toBe(
      SMS_CODE_COPY.rateLimited
    );
    expect(
      smsCodeRefusal(cognitoError('VerifyAuthChallengeResponse failed with error SMS_COUNTRY_NOT_SUPPORTED.'), { now })
    ).toEqual({ reason: 'country_not_supported', message: SMS_CODE_COPY.countryNotSupported });
    expect(smsCodeRefusal(cognitoError(`VerifyAuthChallengeResponse failed with error OTP_RATE_LIMITED:${ahead}.`), { now })).toEqual({
      reason: 'rate_limited',
      message: SMS_CODE_COPY.rateLimitedUntil(time),
      retryAt: ahead,
    });
    const amplify = Object.assign(new Error('Something went wrong'), {
      name: 'AuthError',
      underlyingError: cognitoError(`CreateAuthChallenge failed with error SMS_TEMPORARILY_UNAVAILABLE:${ahead}.`),
    });
    expect(smsCodeRefusal(amplify, { now })?.message).toBe(SMS_CODE_COPY.temporarilyUnavailableUntil(time));
  });

  it('maps a Cognito WAF block (ForbiddenException, WAFFilteredException, 403) to the RATE_LIMITED copy', () => {
    for (const err of [
      cognitoError('Request not allowed due to WAF block.', 'ForbiddenException'),
      cognitoError('blocked', 'WAFFilteredException'),
      Object.assign(new Error('Forbidden'), { $metadata: { httpStatusCode: 403 } }),
    ]) {
      expect(smsCodeRefusal(err, { cognito: true, now })).toEqual({ reason: 'blocked', message: SMS_CODE_COPY.blocked });
    }
    // An HTTP API's 403 is not a WAF block (its WAF answers 429 RATE_LIMITED).
    expect(smsCodeRefusal(sdkError(403, { error: 'Forbidden', code: 'FORBIDDEN' }), { now })).toBeNull();
  });

  it('is null for anything else, so the screen shows the error as before', () => {
    expect(smsCodeRefusal(sdkError(429, { error: 'Too many code requests.' }), { now })).toBeNull();
    expect(smsCodeRefusal(sdkError(400, { code: 'OTP_INVALID' }), { now })).toBeNull();
    expect(smsCodeRefusal(new Error('Network down'), { now })).toBeNull();
    expect(smsCodeRefusal(null, { now })).toBeNull();
  });

  it('locks one number for OTP_RATE_LIMITED, every number for SMS_TEMPORARILY_UNAVAILABLE, until retryAt', () => {
    const limited = smsCodeRefusal(sdkError(429, { code: 'OTP_RATE_LIMITED', retryAt: ahead }), { now });
    const lock = sendLockFor(limited, PHONE)!;
    expect(sendLocked(lock, PHONE, now.getTime())).toBe(true);
    expect(sendLocked(lock, '+919876543210', now.getTime())).toBe(false);
    expect(sendLocked(lock, PHONE, ahead * 1000)).toBe(false);

    const paused = sendLockFor(smsCodeRefusal(sdkError(429, { code: 'SMS_TEMPORARILY_UNAVAILABLE', retryAt: ahead }), { now }), PHONE)!;
    expect(sendLocked(paused, '+919876543210', now.getTime())).toBe(true);

    // No time, or not a limit: nothing to wait for.
    expect(sendLockFor(smsCodeRefusal(sdkError(429, { code: 'OTP_RATE_LIMITED' }), { now }), PHONE)).toBeNull();
    expect(sendLockFor(smsCodeRefusal(sdkError(400, { code: 'SMS_COUNTRY_NOT_SUPPORTED' }), { now }), PHONE)).toBeNull();
  });

  it('email code requests only tell the WAF block apart', () => {
    expect(emailCodeBlockedMessage(sdkError(429, { error: WAF_TEXT, code: 'RATE_LIMITED' }))).toBe(SMS_CODE_COPY.blocked);
    expect(emailCodeBlockedMessage(sdkError(429, { code: 'OTP_RATE_LIMITED' }))).toBeNull();
  });

  it('sign-in: the code-request steps map the codes; Google/Apple keep signInFailureMessage', () => {
    const waf = cognitoError('Request not allowed due to WAF block.', 'ForbiddenException');
    expect(codeRequestFailureMessage(waf, 'fallback')).toBe(SMS_CODE_COPY.blocked);
    expect(signInFailureMessage(waf, 'fallback')).toBe('Request not allowed due to WAF block.');
    // The sign-in gate's refusal still comes first.
    expect(codeRequestFailureMessage(cognitoError('User is disabled.', 'NotAuthorizedException'), 'f')).toBe(
      'This account is being deleted.'
    );
  });
});

describe('phone fields: +91 by default, and an inline note for any other country', () => {
  it('opens on India whatever the browser region', () => {
    expect(defaultCountry().iso2).toBe('IN');
    render(<PhoneNumberInput onChange={() => {}} />);
    expect(screen.getByRole('button', { name: /^Country: .*\+91$/ })).toBeTruthy();
    expect(screen.queryByTestId('sms-country-note')).toBeNull();
  });

  it('says codes only go to +91 as soon as another country is picked, and drops it back on India', () => {
    render(<PhoneNumberInput onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /^Country:/ }));
    fireEvent.change(screen.getByLabelText('Search country or code'), { target: { value: '44' } });
    fireEvent.click(screen.getAllByRole('option').find((o) => o.textContent?.includes('+44'))!);
    expect(screen.getByTestId('sms-country-note').textContent).toBe(SMS_CODE_COPY.countryNotSupported);

    fireEvent.click(screen.getByRole('button', { name: /^Country:/ }));
    fireEvent.change(screen.getByLabelText('Search country or code'), { target: { value: '91' } });
    fireEvent.click(screen.getAllByRole('option').find((o) => o.textContent?.includes('+91'))!);
    expect(screen.queryByTestId('sms-country-note')).toBeNull();
  });

  it('a pasted international number selects its country and shows the note', () => {
    render(<PhoneNumberInput onChange={() => {}} />);
    fireEvent.change(screen.getByLabelText('Phone number, without the country code'), { target: { value: '+12025550123' } });
    expect(screen.getByTestId('sms-country-note')).toBeTruthy();
  });
});

describe('registration (RedeemInvite)', () => {
  beforeEach(() => {
    vi.spyOn(IdentityApi, 'validateInvite').mockResolvedValue({} as never);
    vi.spyOn(IdentityApi, 'requestPhoneOtp').mockResolvedValue({} as never);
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

  async function toPhoneStep(phone = PHONE) {
    renderFlow();
    fireEvent.change(screen.getByLabelText(/invite code/i), { target: { value: 'OHK-1234-5678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Redeem Invite' }));
    fireEvent.change(await screen.findByLabelText('Phone number, without the country code'), { target: { value: phone } });
  }

  const errorBox = () => document.querySelector('p.text-red-700')?.textContent;

  it.each(cases().http)('Send Code, %s: says why', async (_code, err, message) => {
    vi.mocked(IdentityApi.requestPhoneOtp).mockRejectedValueOnce(err);
    await toPhoneStep();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send Code' })));
    await waitFor(() => expect(errorBox()).toBe(message));
    expect(screen.queryByText(/UnknownError/)).toBeNull();
  });

  it.each(cases().http)('Resend, %s: says why', async (_code, err, message) => {
    fakeTime();
    await toPhoneStep();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send Code' })));
    await screen.findByRole('button', { name: /resend code in/i });
    await advance(61_000);
    vi.mocked(IdentityApi.requestPhoneOtp).mockRejectedValueOnce(err);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Resend verification code' })));
    await waitFor(() => expect(errorBox()).toBe(message));
  });

  it('the field opens on +91; another country shows the note before sending, and the server still answers', async () => {
    await toPhoneStep('+447911123456');
    expect(screen.getByTestId('sms-country-note').textContent).toBe(SMS_CODE_COPY.countryNotSupported);
    vi.mocked(IdentityApi.requestPhoneOtp).mockRejectedValueOnce(sdkError(400, { code: 'SMS_COUNTRY_NOT_SUPPORTED' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send Code' })));
    expect(IdentityApi.requestPhoneOtp).toHaveBeenCalledWith('+447911123456');
    await waitFor(() => expect(errorBox()).toBe(SMS_CODE_COPY.countryNotSupported));
  });

  it('OTP_RATE_LIMITED: Send Code stays disabled, showing the time, until retryAt', async () => {
    fakeTime();
    const retryAt = nowSeconds() + 600;
    vi.mocked(IdentityApi.requestPhoneOtp).mockRejectedValueOnce(sdkError(429, { code: 'OTP_RATE_LIMITED', retryAt }));
    await toPhoneStep();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send Code' })));
    const locked = (await screen.findByRole('button', { name: `Send code after ${at(retryAt)}` })) as HTMLButtonElement;
    expect(locked.disabled).toBe(true);
    fireEvent.click(locked);
    expect(IdentityApi.requestPhoneOtp).toHaveBeenCalledTimes(1);

    await advance(601_000);
    const open = screen.getByRole('button', { name: 'Send Code' }) as HTMLButtonElement;
    expect(open.disabled).toBe(false);
  });

  it('SMS_TEMPORARILY_UNAVAILABLE on Resend: Resend stays disabled until retryAt', async () => {
    fakeTime();
    await toPhoneStep();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send Code' })));
    await screen.findByRole('button', { name: /resend code in/i });
    await advance(61_000);
    const retryAt = nowSeconds() + 300;
    vi.mocked(IdentityApi.requestPhoneOtp).mockRejectedValueOnce(sdkError(429, { code: 'SMS_TEMPORARILY_UNAVAILABLE', retryAt }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Resend verification code' })));
    const locked = (await screen.findByRole('button', { name: `Resend code after ${at(retryAt)}` })) as HTMLButtonElement;
    expect(locked.disabled).toBe(true);

    await advance(301_000);
    expect((screen.getByRole('button', { name: 'Resend verification code' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('sign-in (Login)', () => {
  const auth = {
    getAvailableFirstFactors: vi.fn(),
    loginWithPasskey: vi.fn(),
    requestOtp: vi.fn(),
    confirmLogin: vi.fn(),
    loginWithPassword: vi.fn(),
    requestPasswordReset: vi.fn(),
    confirmPasswordSet: vi.fn(),
    signInWithGoogle: vi.fn(),
    signInWithApple: vi.fn(),
    logout: vi.fn(),
  };
  const CODE_SENT = { isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE' } };

  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    useAppStore.setState({ isAuthenticated: false, currentUser: null });
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
    auth.getAvailableFirstFactors.mockResolvedValue(['PASSWORD_SRP', 'PASSWORD']);
    auth.requestOtp.mockResolvedValue(CODE_SENT);
    auth.requestPasswordReset.mockResolvedValue({});
    auth.logout.mockResolvedValue(undefined);
  });

  const wrap = (node: ReactNode) => (
    <MemoryRouter>
      <ToastProvider>{node}</ToastProvider>
    </MemoryRouter>
  );
  const errorBox = () => document.querySelector('p.text-red-700')?.textContent;
  const phoneBox = () => screen.getByLabelText('Phone number, without the country code');

  async function signIn(phone = PHONE) {
    render(wrap(<Login />));
    fireEvent.change(phoneBox(), { target: { value: phone } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Sign in$/ })));
  }

  it.each(cases().cognito)('Sign in (code request), %s: says why', async (_code, err, message) => {
    auth.requestOtp.mockRejectedValueOnce(err);
    await signIn();
    await waitFor(() => expect(errorBox()).toBe(message));
  });

  it.each(cases().cognito)('Resend, %s: says why', async (_code, err, message) => {
    fakeTime();
    await signIn();
    await screen.findByRole('button', { name: /resend code in/i });
    await advance(61_000);
    auth.requestOtp.mockRejectedValueOnce(err);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Resend verification code' })));
    await waitFor(() => expect(errorBox()).toBe(message));
  });

  it('a Cognito 403 without a name is the WAF block too', async () => {
    auth.requestOtp.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { $metadata: { httpStatusCode: 403 } }));
    await signIn();
    await waitFor(() => expect(errorBox()).toBe(SMS_CODE_COPY.blocked));
  });

  it('the field opens on +91; another country shows the note, and Sign in still asks Cognito', async () => {
    render(wrap(<Login />));
    expect(screen.queryByTestId('sms-country-note')).toBeNull();
    fireEvent.change(phoneBox(), { target: { value: '+12025550123' } });
    expect(screen.getByTestId('sms-country-note').textContent).toBe(SMS_CODE_COPY.countryNotSupported);
    auth.requestOtp.mockRejectedValueOnce(cognitoError('DefineAuthChallenge failed with error SMS_COUNTRY_NOT_SUPPORTED.'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Sign in$/ })));
    expect(auth.requestOtp).toHaveBeenCalledWith('+12025550123');
    await waitFor(() => expect(errorBox()).toBe(SMS_CODE_COPY.countryNotSupported));
  });

  it('OTP_RATE_LIMITED: Sign in stays disabled for that number until retryAt; another number can sign in', async () => {
    fakeTime();
    const retryAt = nowSeconds() + 600;
    auth.requestOtp.mockRejectedValueOnce(cognitoError(`DefineAuthChallenge failed with error OTP_RATE_LIMITED:${retryAt}.`));
    await signIn();
    const locked = (await screen.findByRole('button', { name: `Sign in after ${at(retryAt)}` })) as HTMLButtonElement;
    expect(locked.disabled).toBe(true);

    fireEvent.change(phoneBox(), { target: { value: '+919876543210' } });
    expect((screen.getByRole('button', { name: /^Sign in$/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(phoneBox(), { target: { value: PHONE } });
    expect(screen.getByRole('button', { name: `Sign in after ${at(retryAt)}` })).toBeTruthy();

    await advance(601_000);
    expect((screen.getByRole('button', { name: /^Sign in$/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('SMS_TEMPORARILY_UNAVAILABLE on Resend: Resend stays disabled until retryAt', async () => {
    fakeTime();
    await signIn();
    await screen.findByRole('button', { name: /resend code in/i });
    await advance(61_000);
    const retryAt = nowSeconds() + 300;
    auth.requestOtp.mockRejectedValueOnce(cognitoError(`DefineAuthChallenge failed with error SMS_TEMPORARILY_UNAVAILABLE:${retryAt}.`));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Resend verification code' })));
    const locked = (await screen.findByRole('button', { name: `Resend code after ${at(retryAt)}` })) as HTMLButtonElement;
    expect(locked.disabled).toBe(true);
    fireEvent.click(locked);
    expect(auth.requestOtp).toHaveBeenCalledTimes(2);

    await advance(301_000);
    expect((screen.getByRole('button', { name: 'Resend verification code' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('password reset: notes +91 only near the number, and says a code comes only if it can', async () => {
    render(wrap(<Login />));
    fireEvent.change(phoneBox(), { target: { value: PHONE } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Forgot your password/ })));
    expect(auth.requestPasswordReset).toHaveBeenCalledWith(PHONE);
    const block = await screen.findByTestId('reset-number');
    expect(block.textContent).toContain('+91 81309 28886');
    expect(block.textContent).toContain('Codes are sent to Indian (+91) numbers only.');
    expect(block.textContent).toContain('If this number can receive codes, you\u2019ll get one shortly.');
    // The toast says no more than the screen: nothing about whether a code was sent.
    expect(screen.queryByText(/Verification code sent/)).toBeNull();
    expect(screen.getAllByText(SMS_CODE_COPY.resetMaybeSent).length).toBeGreaterThan(1);
  });

  it('password reset: a WAF block says to wait', async () => {
    auth.requestPasswordReset.mockRejectedValueOnce(cognitoError('Request not allowed due to WAF block.', 'ForbiddenException'));
    render(wrap(<Login />));
    fireEvent.change(phoneBox(), { target: { value: PHONE } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Forgot your password/ })));
    await waitFor(() => expect(errorBox()).toBe(SMS_CODE_COPY.blocked));
  });
});

describe('phone change (Account settings)', () => {
  const auth = { getCurrentUser: vi.fn(), listPasskeys: vi.fn() };

  beforeEach(() => {
    useAppStore.setState({ currentUser: { id: 'u1', userId: 'u1' } as unknown as UserProfile });
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
    auth.getCurrentUser.mockResolvedValue({ username: 'u1', email: '', sub: 'u1' });
    auth.listPasskeys.mockResolvedValue([]);
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
    vi.spyOn(IdentityApi, 'requestPhoneUpdateOtp').mockResolvedValue({} as never);
  });

  async function renderCard(phone = PHONE) {
    render(
      <ToastProvider>
        <AccountSettingsCard />
      </ToastProvider>
    );
    await waitFor(() => expect(IdentityApi.getUser).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Phone number, without the country code'), { target: { value: phone } });
  }
  const send = () => act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send code' })));

  it.each(cases().http)('Send code, %s: says why', async (_code, err, message) => {
    vi.mocked(IdentityApi.requestPhoneUpdateOtp).mockRejectedValueOnce(err);
    await renderCard();
    await send();
    expect((await screen.findByTestId('phone-request-error')).textContent).toBe(message);
  });

  it('the field opens on +91; another country shows the note, and the server still answers', async () => {
    await renderCard('+447911123456');
    expect(screen.getByTestId('sms-country-note').textContent).toBe(SMS_CODE_COPY.countryNotSupported);
    vi.mocked(IdentityApi.requestPhoneUpdateOtp).mockRejectedValueOnce(sdkError(400, { code: 'SMS_COUNTRY_NOT_SUPPORTED' }));
    await send();
    expect(IdentityApi.requestPhoneUpdateOtp).toHaveBeenCalledWith('+447911123456');
    expect((await screen.findByTestId('phone-request-error')).textContent).toBe(SMS_CODE_COPY.countryNotSupported);
  });

  it('OTP_RATE_LIMITED: Send code stays disabled, showing the time, until retryAt', async () => {
    fakeTime();
    const retryAt = nowSeconds() + 600;
    vi.mocked(IdentityApi.requestPhoneUpdateOtp).mockRejectedValueOnce(sdkError(429, { code: 'OTP_RATE_LIMITED', retryAt }));
    await renderCard();
    await send();
    const locked = (await screen.findByRole('button', { name: `Send code after ${at(retryAt)}` })) as HTMLButtonElement;
    expect(locked.disabled).toBe(true);

    await advance(601_000);
    expect((screen.getByRole('button', { name: 'Send code' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('email code request: a WAF block says to wait', async () => {
    vi.spyOn(IdentityApi, 'requestEmailOtp').mockRejectedValueOnce(sdkError(429, { error: WAF_TEXT, code: 'RATE_LIMITED' }));
    render(
      <ToastProvider>
        <AccountSettingsCard />
      </ToastProvider>
    );
    fireEvent.change(await screen.findByPlaceholderText('you@example.com'), { target: { value: 'me@example.com' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add' })));
    expect((await screen.findAllByText(SMS_CODE_COPY.blocked)).length).toBeGreaterThan(0);
  });
});

describe('email code request (sign-in setup)', () => {
  it('a WAF block says to wait', async () => {
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue({
      getCurrentUser: vi.fn().mockResolvedValue({ username: 'u1', email: '', sub: 'sub-1' }),
    } as never);
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'sub-1' } as never);
    vi.spyOn(IdentityApi, 'requestEmailOtp').mockRejectedValueOnce(sdkError(429, { error: WAF_TEXT, code: 'RATE_LIMITED' }));
    render(
      <MemoryRouter>
        <ToastProvider>
          <AuthSetupWizard />
        </ToastProvider>
      </MemoryRouter>
    );
    fireEvent.change(await screen.findByPlaceholderText('you@example.com'), { target: { value: 'me@example.com' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue' })));
    expect((await screen.findAllByText(SMS_CODE_COPY.blocked)).length).toBeGreaterThan(0);
  });
});
