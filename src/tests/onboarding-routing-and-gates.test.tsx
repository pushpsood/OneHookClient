// @vitest-environment jsdom
/**
 * Onboarding routing and the onboarding wizard's safety rails (audit #9 and #28, web):
 *
 *  - only a 404 or an ONBOARDING state sends a member to the wizard; any other failed State read is a
 *    retry screen, on /app and on /onboarding (it used to loop between the two);
 *  - a failed profile read in the app shell shows the retry screen, never the wizard;
 *  - complete-onboarding's gate (409, body code CONFLICT, gate at the start of the text) is shown, and
 *    the two gates waiting cannot fix are not retried;
 *  - the wizard ends the session on ACCOUNT_CLOSED, offers Delete account, and treats a refused date
 *    of birth as final.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';

const linkAppleAccount = vi.hoisted(() => vi.fn());
vi.mock('../lib/social-link', () => ({ linkAppleAccount, linkGoogleAccount: vi.fn() }));

const sdk = vi.hoisted(() => ({ completeOnboarding: vi.fn() }));
vi.mock('../api/sdk-client', () => ({ sdkClient: sdk }));
vi.mock('../lib/local-dev', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/local-dev')>()),
  isLocalDevHost: () => false,
}));

const stateRead = vi.hoisted(() => ({
  value: { userState: null as unknown, loading: false, error: null as unknown, refetch: vi.fn() },
}));
vi.mock('../hooks/use-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/use-api')>()),
  useUserState: () => stateRead.value,
}));
vi.mock('../hooks/use-registration-prerequisites', () => ({
  useRegistrationPrerequisites: () => ({ loading: false, satisfied: true, missing: [], recheck: vi.fn(), checkFailed: false }),
}));

const notifications = vi.hoisted(() => ({ emit: null as null | ((n: unknown) => void) }));
vi.mock('../api/notifications', () => ({
  NotificationsApi: {
    subscribe: (_userId: string, cb: (n: unknown) => void) => {
      notifications.emit = cb;
      return () => {
        notifications.emit = null;
      };
    },
  },
}));

import { OnboardedRoute, OnboardingGuard } from '../App';
import { memberDestination } from '../lib/onboarding-route';
import { ACCOUNT_LOAD_ERROR_COPY } from '../components/common/AccountLoadError';
import { ToastProvider } from '../components/common/Toast';
import { OnboardingWizard } from '../components/onboarding/OnboardingWizard';
import { StateApi } from '../api/state';
import { ProfileApi } from '../api/profile';
import { IdentityApi } from '../api/identity';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import { UserState } from '../types';
import { isPermanentOnboardingGate, onboardingGate, onboardingGateMessage } from '../utils/dob';
import { UNDER_AGE_SIGN_UP_CANCELLED, isUnderAgeRefusal } from '../lib/under-age';
import { peekSignedOutNotice, resetSessionEndedForTests } from '../lib/session-ended';

/** What the Smithy SDK throws for a OneHook error body: `message` is the "UnknownError" placeholder. */
const sdkError = (status: number, code: string, error: string) =>
  Object.assign(new Error('UnknownError'), { code, error, $metadata: { httpStatusCode: status } });

const auth = {
  logout: vi.fn(async () => undefined),
  checkSession: vi.fn(async () => 'valid' as const),
  getCurrentUser: vi.fn(async () => ({ username: 'sub-asha', email: '', sub: 'sub-asha' })),
  getPasskeyUserHandle: vi.fn(async () => null),
};

beforeAll(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    if (typeof window[name]?.getItem !== 'function') {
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
      Object.defineProperty(window, name, { configurable: true, value: storage });
      Object.defineProperty(globalThis, name, { configurable: true, value: storage });
    }
  }
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetSessionEndedForTests();
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  stateRead.value = { userState: null, loading: false, error: null, refetch: vi.fn() };
  useAppStore.setState({ isAuthenticated: true, userState: null, currentUser: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const at = (path: string, routes: ReactNode) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <Routes>{routes}</Routes>
      </ToastProvider>
    </MemoryRouter>
  );

const guardedRoutes = (
  <>
    <Route path="/app" element={<OnboardedRoute><div>APP</div></OnboardedRoute>} />
    <Route path="/onboarding" element={<OnboardingGuard><div>WIZARD</div></OnboardingGuard>} />
    <Route path="/login" element={<div>LOGIN</div>} />
  </>
);

describe('memberDestination (lib/onboarding-route.ts)', () => {
  it('sends to onboarding only for an ONBOARDING state or a 404', () => {
    expect(memberDestination({ userState: { state: UserState.ONBOARDING }, loading: false, error: null })).toBe('onboarding');
    expect(memberDestination({ userState: null, loading: false, error: sdkError(404, 'NOT_FOUND', 'x') })).toBe('onboarding');
    expect(memberDestination({ userState: { state: UserState.AVAILABLE }, loading: false, error: null })).toBe('app');
    expect(memberDestination({ userState: null, loading: true, error: null })).toBe('loading');
    for (const error of [sdkError(500, 'INTERNAL_ERROR', 'boom'), sdkError(403, 'FORBIDDEN', 'no'), new TypeError('Failed to fetch')]) {
      expect(memberDestination({ userState: null, loading: false, error })).toBe('retry');
    }
  });
});

describe('route guards', () => {
  it('/app: a failed State read is a retry screen, not the wizard', async () => {
    stateRead.value = { ...stateRead.value, error: sdkError(503, 'UNAVAILABLE', 'State is unavailable.') };
    at('/app', guardedRoutes);
    expect(await screen.findByText(ACCOUNT_LOAD_ERROR_COPY.stateTitle)).toBeTruthy();
    expect(screen.getByText('State is unavailable.')).toBeTruthy();
    expect(screen.queryByText('WIZARD')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(stateRead.value.refetch).toHaveBeenCalled();
  });

  it('/app: a 404 (no state record) goes to the wizard', async () => {
    stateRead.value = { ...stateRead.value, error: sdkError(404, 'NOT_FOUND', 'User state not found') };
    at('/app', guardedRoutes);
    expect(await screen.findByText('WIZARD')).toBeTruthy();
  });

  it('/onboarding: a failed State read is a retry screen too (no wizard, no bounce to /app)', async () => {
    stateRead.value = { ...stateRead.value, error: sdkError(500, 'INTERNAL_ERROR', '') };
    at('/onboarding', guardedRoutes);
    expect(await screen.findByText(ACCOUNT_LOAD_ERROR_COPY.stateTitle)).toBeTruthy();
    // The SDK's placeholder never reaches the member.
    expect(screen.queryByText('UnknownError')).toBeNull();
    expect(screen.getByText(ACCOUNT_LOAD_ERROR_COPY.fallback)).toBeTruthy();
    expect(screen.queryByText('WIZARD')).toBeNull();
    expect(screen.queryByText('APP')).toBeNull();
  });

  it('a member past onboarding goes to /app from /onboarding', async () => {
    useAppStore.setState({ userState: { state: UserState.AVAILABLE } as never });
    at('/onboarding', guardedRoutes);
    expect(await screen.findByText('APP')).toBeTruthy();
  });
});

describe('complete-onboarding gates', () => {
  const gate409 = (gate: string) => sdkError(409, 'CONFLICT', `${gate}: Add your date of birth before finishing setup.`);

  it('reads the gate from the text when the body code is the generic CONFLICT', () => {
    expect(onboardingGate(gate409('BIRTH_DATE_REQUIRED'))).toBe('BIRTH_DATE_REQUIRED');
    expect(onboardingGate(gate409('PROFILE_REQUIRED'))).toBe('PROFILE_REQUIRED');
    expect(onboardingGate(sdkError(409, 'PROFILE_CHECK_UNAVAILABLE', 'x'))).toBe('PROFILE_CHECK_UNAVAILABLE');
    expect(onboardingGate(sdkError(409, 'CONFLICT', 'Your sign-in credentials are not fully set up'))).toBeNull();
    expect(isPermanentOnboardingGate('BIRTH_DATE_REQUIRED')).toBe(true);
    expect(isPermanentOnboardingGate('PROFILE_CHECK_UNAVAILABLE')).toBe(false);
  });

  it('does not retry a gate that waiting cannot fix; still retries the credential 409', async () => {
    vi.useFakeTimers();
    sdk.completeOnboarding.mockReset().mockRejectedValue(gate409('BIRTH_DATE_REQUIRED'));
    await expect(StateApi.completeOnboarding()).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(sdk.completeOnboarding).toHaveBeenCalledTimes(1);

    sdk.completeOnboarding
      .mockReset()
      .mockRejectedValueOnce(sdkError(409, 'CONFLICT', 'Your sign-in credentials are not fully set up'))
      .mockResolvedValueOnce({ status: 'ONBOARDING_COMPLETE' });
    const done = StateApi.completeOnboarding();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(done).resolves.toEqual({ status: 'ONBOARDING_COMPLETE' });
    expect(sdk.completeOnboarding).toHaveBeenCalledTimes(2);
  });
});

describe('onboarding wizard', () => {
  function renderWizard(birthDate = '1990-01-01', read?: typeof ProfileApi.getMine) {
    useAppStore.setState({
      currentUser: { id: 'sub-asha', displayName: 'Asha', birthDetails: { date: birthDate, provisional: false } } as never,
    });
    const getMine = vi.spyOn(ProfileApi, 'getMine');
    if (read) getMine.mockImplementation(read);
    else getMine.mockRejectedValue(sdkError(404, 'NOT_FOUND', 'none'));
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'sub-asha', hasPassword: true, username: 'asha' } as never);
    return at('/onboarding', (
      <>
        <Route path="/onboarding" element={<OnboardingWizard />} />
        <Route path="/login" element={<div>LOGIN</div>} />
        <Route path="/app" element={<div>APP</div>} />
      </>
    ));
  }

  const owner = (overrides = {}) => ({
    chat: {
      userId: 'sub-asha', displayName: 'Sunny Otter', editToken: 'chat@2',
      birthDetails: { date: '1990-01-01' }, moderationStatus: 'APPROVED',
      fieldModerationStatus: { displayName: 'APPROVED', generatedDisplayName: 'APPROVED' },
      ...overrides,
    },
  });
  const continueStep = async () => {
    const button = await screen.findByRole('button', { name: /^(Continue|Skip photo & continue)$/ });
    await act(async () => fireEvent.click(button));
  };
  const backStep = async () => {
    const button = await screen.findByRole('button', { name: 'Back' });
    await act(async () => fireEvent.click(button));
  };

  it('uses the reviewed owner name and saves only a deliberate rename with the owner token', async () => {
    const upsert = vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({} as never);
    renderWizard(undefined, async () => owner());
    const name = await screen.findByDisplayValue('Sunny Otter');
    expect(screen.getByText(/assigned this name after review/)).toBeTruthy();
    fireEvent.change(name, { target: { value: 'Mira' } });
    expect(screen.queryByText(/assigned this name after review/)).toBeNull();
    await continueStep();
    await continueStep();
    expect(upsert).toHaveBeenCalledExactlyOnceWith({ editToken: 'chat@2', displayName: 'Mira' });
  });

  it('creates once after a 404, then reads the current CHAT token on Back and skips unchanged writes', async () => {
    const read = vi.fn<typeof ProfileApi.getMine>()
      .mockRejectedValueOnce(sdkError(404, 'NOT_FOUND', 'none'))
      .mockResolvedValueOnce(owner({ moderationStatus: 'PENDING_TEXT', displayName: 'Asha',
        fieldModerationStatus: { displayName: 'PENDING' }, editToken: 'chat@1' }))
      .mockResolvedValue(owner());
    const upsert = vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({} as never);
    renderWizard(undefined, read);
    await continueStep();
    await continueStep();
    expect(upsert).toHaveBeenCalledExactlyOnceWith({ displayName: 'Asha', birthDetails: { date: '1990-01-01' } });
    await backStep();
    await backStep();
    expect(screen.getByText(/under review/)).toBeTruthy();
    await continueStep();
    await continueStep();
    expect(upsert).toHaveBeenCalledTimes(1);
    await backStep();
    await backStep();
    fireEvent.change(await screen.findByDisplayValue('Sunny Otter'), { target: { value: 'Ren' } });
    await continueStep();
    await continueStep();
    expect(upsert).toHaveBeenLastCalledWith({ displayName: 'Ren', editToken: 'chat@2' });
  });

  it('refreshes conflicts for review without replaying the overwritten name', async () => {
    const upsert = vi.spyOn(ProfileApi, 'upsertChat')
      .mockRejectedValueOnce(sdkError(409, 'CONFLICT', 'Stale edit'))
      .mockResolvedValue({} as never);
    renderWizard(undefined, vi.fn<typeof ProfileApi.getMine>().mockResolvedValueOnce(owner())
      .mockResolvedValue(owner({ displayName: 'Mira', fieldModerationStatus: { displayName: 'APPROVED' }, editToken: 'chat@3' })));
    fireEvent.change(await screen.findByDisplayValue('Sunny Otter'), { target: { value: 'My edit' } });
    await continueStep();
    await continueStep();
    expect((await screen.findByRole('alert')).textContent).toMatch(/profile changed/);
    expect(upsert).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByDisplayValue('Mira'), { target: { value: 'My second edit' } });
    await continueStep();
    await continueStep();
    expect(upsert).toHaveBeenLastCalledWith({ editToken: 'chat@3', displayName: 'My second edit' });
  });

  it('requires a valid owner and token before editing and retries failed reads without creating a profile', async () => {
    const read = vi.fn<typeof ProfileApi.getMine>()
      .mockResolvedValueOnce(owner({ userId: 'different-owner' }))
      .mockResolvedValueOnce(owner({ editToken: undefined }))
      .mockRejectedValueOnce(sdkError(503, 'UNAVAILABLE', 'Try later'))
      .mockResolvedValue(owner());
    const upsert = vi.spyOn(ProfileApi, 'upsertChat');
    renderWizard(undefined, read);
    for (let i = 0; i < 3; i++) {
      const retry = await screen.findByRole('button', { name: 'Try again' });
      expect(screen.queryByDisplayValue('Sunny Otter')).toBeNull();
      await act(async () => fireEvent.click(retry));
    }
    expect(await screen.findByDisplayValue('Sunny Otter')).toBeTruthy();
    await continueStep();
    await continueStep();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('finishes with Profile’s latest reviewed name and token instead of the original signup suggestion', async () => {
    const upsert = vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({} as never);
    sdk.completeOnboarding.mockReset().mockResolvedValue({ status: 'ONBOARDING_COMPLETE' });
    renderWizard(undefined, vi.fn<typeof ProfileApi.getMine>()
      .mockRejectedValueOnce(sdkError(404, 'NOT_FOUND', 'none')).mockResolvedValue(owner()));
    for (let i = 0; i < 4; i++) await continueStep();
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Skip for now' }).at(-1)!));
    expect(await screen.findByText('APP')).toBeTruthy();
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().currentUser).toMatchObject({
      id: 'sub-asha', displayName: 'Sunny Otter', chatEditToken: 'chat@2',
    });
  });

  it('allows cancelling Apple, retrying, then linking without changing Google or advancing', async () => {
    vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({} as never);
    renderWizard();
    await waitFor(() => expect(IdentityApi.getUser).toHaveBeenCalled());
    for (let i = 0; i < 3; i++) {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: /^(Continue|Skip photo & continue)$/ })));
    }
    const apple = () => screen.getByRole('button', { name: 'Link Apple' });
    linkAppleAccount.mockRejectedValueOnce(new Error('Apple sign-in was cancelled.'));
    await act(async () => fireEvent.click(apple()));
    expect(screen.queryByRole('alert')).toBeNull();
    let finish!: () => void;
    linkAppleAccount.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    fireEvent.click(apple());
    for (const name of ['Back', 'Skip', 'Continue', 'Link Google']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    await act(async () => finish());
    expect((screen.getByRole('button', { name: /Apple · Linked/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Link Google' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the specific gate message when Finish hits BIRTH_DATE_REQUIRED, and goes back to that step', async () => {
    vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({} as never);
    sdk.completeOnboarding.mockReset().mockRejectedValue(
      sdkError(409, 'CONFLICT', 'BIRTH_DATE_REQUIRED: Add your date of birth before finishing setup.')
    );
    renderWizard();
    await waitFor(() => expect(IdentityApi.getUser).toHaveBeenCalled());
    const next = () => screen.getByRole('button', { name: /^(Continue|Skip photo & continue)$/ });
    await act(async () => fireEvent.click(next())); // basics
    await act(async () => fireEvent.click(next())); // photo
    await act(async () => fireEvent.click(next())); // username
    // Sign-in options, then recovery's "Skip for now" finishes.
    await act(async () => fireEvent.click(next()));
    // The recovery step's own "Skip for now" (the header one signs out).
    const finish = screen.getAllByRole('button', { name: 'Skip for now' }).at(-1)!;
    await act(async () => fireEvent.click(finish));
    const expected = onboardingGateMessage('BIRTH_DATE_REQUIRED')!;
    expect(await screen.findAllByText(expected)).not.toHaveLength(0);
    expect(sdk.completeOnboarding).toHaveBeenCalledTimes(1);
    // Back on the first step, with the date field open again.
    expect(screen.getByText('Create Your Profile')).toBeTruthy();
  });

  it('signs out when the account is deleted elsewhere (ACCOUNT_CLOSED)', async () => {
    renderWizard();
    await waitFor(() => expect(notifications.emit).toBeTypeOf('function'));
    act(() => notifications.emit?.({ id: 'n1', userId: 'sub-asha', kind: 'ACCOUNT_CLOSED' }));
    await waitFor(() => expect(screen.getByText('LOGIN')).toBeTruthy());
    expect(auth.logout).toHaveBeenCalledWith({ keysAlreadyGone: true });
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });

  it('offers Delete account, with the same DELETE confirmation as Settings', async () => {
    const del = vi.spyOn(ProfileApi, 'delete').mockResolvedValue({} as never);
    renderWizard();
    await waitFor(() => expect(IdentityApi.getUser).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Delete account/ }));
    const confirm = screen.getByRole('button', { name: 'Confirm Delete' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('DELETE'), { target: { value: 'DELETE' } });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await act(async () => fireEvent.click(confirm));
    expect(del).toHaveBeenCalledWith('sub-asha');
    vi.clearAllTimers();
  });

  const underAge = () =>
    sdkError(400, 'AGE_REQUIREMENT_NOT_MET', 'OneHook is for adults (18+) only.');

  /** Signed out to the sign-in screen with the reason, the account's local data gone, nothing kept. */
  async function expectSignUpCancelled() {
    expect(await screen.findByText('LOGIN')).toBeTruthy();
    expect(auth.logout).toHaveBeenCalledWith({ keysAlreadyGone: true });
    expect(useAppStore.getState().isAuthenticated).toBe(false);
    expect(peekSignedOutNotice()).toBe(UNDER_AGE_SIGN_UP_CANCELLED);
    expect(UNDER_AGE_SIGN_UP_CANCELLED).toBe(
      'OneHook is for adults (18+) only. Your sign-up was cancelled and nothing was kept.'
    );
    for (let i = 0; i < localStorage.length; i += 1) {
      expect(localStorage.key(i)).not.toMatch(/ageBlocked|sub-asha/);
    }
  }

  it('signs out when the server refuses the date of birth as under 18 (the backend deletes the account)', async () => {
    const del = vi.spyOn(ProfileApi, 'delete').mockResolvedValue({} as never);
    vi.spyOn(ProfileApi, 'upsertChat').mockRejectedValue(underAge());
    renderWizard();
    await waitFor(() => expect(IdentityApi.getUser).toHaveBeenCalled());
    const next = () => screen.getByRole('button', { name: /^(Continue|Skip photo & continue)$/ });
    await act(async () => fireEvent.click(next())); // basics
    await act(async () => fireEvent.click(next())); // photo: the server says no
    await expectSignUpCancelled();
    // The server already deletes the account; the browser does not ask again.
    expect(del).not.toHaveBeenCalled();
  });

  it('sends a confirmed under-18 date to the server at once, so the sign-up is cancelled there too', async () => {
    const upsert = vi.spyOn(ProfileApi, 'upsertChat').mockRejectedValue(underAge());
    renderWizard('2015-01-01');
    await waitFor(() => expect(IdentityApi.getUser).toHaveBeenCalled());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Continue$/ })));
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ birthDetails: { date: '2015-01-01' } }));
    await expectSignUpCancelled();
  });

  it('removes the per-account age lock older versions stored', async () => {
    localStorage.setItem('onehook.onboarding.ageBlocked.sub-asha', '1');
    renderWizard();
    await waitFor(() => expect(localStorage.getItem('onehook.onboarding.ageBlocked.sub-asha')).toBeNull());
    expect(screen.getByText('Create Your Profile')).toBeTruthy();
  });

  it('recognises the refusal by its code, and by the new text only as a fallback', () => {
    expect(isUnderAgeRefusal(underAge())).toBe(true);
    expect(isUnderAgeRefusal(sdkError(400, 'BAD_REQUEST', 'OneHook is for adults (18+) only.'))).toBe(true);
    expect(isUnderAgeRefusal(sdkError(400, 'BAD_REQUEST', 'birthDetails.date must be yyyy-MM-dd'))).toBe(false);
    expect(isUnderAgeRefusal(sdkError(409, 'AGE_REQUIREMENT_NOT_MET', 'x'))).toBe(false);
  });
});
