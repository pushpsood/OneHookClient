import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Onboarding account steps and username sign-in (spec: username, password, sign-in options, account
 * recovery): the pure rules in lib/account-setup.ts and lib/account-recovery.ts, and the Identity
 * wrappers against a fake generated SDK.
 */
const sdk = vi.hoisted(() => ({
  checkUsernameAvailability: vi.fn(),
  updateUsername: vi.fn(),
  setPassword: vi.fn(),
}));
vi.mock('../api/sdk-client', () => ({ sdkClient: sdk }));

import { IdentityApi } from '../api/identity';
import {
  ONBOARDING_STEPS,
  canContinueUsername,
  checkFromError,
  checkFromResponse,
  isProviderCancel,
  normalizeUsername,
  onboardingNextValue,
  onboardingSteps,
  passwordError,
  setPasswordFailure,
  stepAfter,
  stepBefore,
  updateUsernameFailure,
  usernameCheckMessage,
  usernameFormatError,
} from '../lib/account-setup';
import {
  RECOVERY_COPY,
  type PasskeySetupDeps,
  isCancelError,
  setUpRestorePasskey,
} from '../lib/account-recovery';
import { UI_ELEMENTS } from '../lib/analytics/generated/telemetryCatalog';

/** What the SDK throws for `{error, code}`: body fields copied, message = "UnknownError". */
const sdkError = (status: number, error: string, code?: string) =>
  Object.assign(new Error('UnknownError'), {
    name: code ?? 'UnknownError',
    error,
    ...(code ? { code } : {}),
    $metadata: { httpStatusCode: status },
  });

beforeEach(() => Object.values(sdk).forEach((fn) => fn.mockReset()));

describe('IdentityApi account operations', () => {
  it('CheckUsernameAvailability sends the handle as the path label (the SDK escapes it)', async () => {
    sdk.checkUsernameAvailability.mockResolvedValue({ username: 'a.b', status: 'AVAILABLE' });
    await expect(IdentityApi.checkUsernameAvailability('a.b')).resolves.toMatchObject({ status: 'AVAILABLE' });
    expect(sdk.checkUsernameAvailability).toHaveBeenCalledWith({ username: 'a.b' });
  });

  it('UpdateUsername and SetPassword send their request bodies', async () => {
    sdk.updateUsername.mockResolvedValue({ status: 'UPDATED', username: 'asha' });
    sdk.setPassword.mockResolvedValue({ status: 'PASSWORD_SET' });
    await IdentityApi.updateUsername('asha');
    await IdentityApi.setPassword('correct horse!');
    expect(sdk.updateUsername).toHaveBeenCalledWith({ username: 'asha' });
    expect(sdk.setPassword).toHaveBeenCalledWith({ password: 'correct horse!' });
  });
});

describe('onboarding steps', () => {
  it('runs basics, photo, username, password, social, recovery', () => {
    expect(onboardingSteps(false)).toEqual(['basics', 'photo', 'username', 'password', 'social', 'recovery']);
    expect(ONBOARDING_STEPS).toEqual(onboardingSteps(false));
  });

  it('skips the password step when GetUser says a password exists', () => {
    const steps = onboardingSteps(true);
    expect(steps).not.toContain('password');
    expect(stepAfter(steps, 'username')).toBe('social');
    expect(stepBefore(steps, 'social')).toBe('username');
  });

  it('finishes after recovery and has no step before basics', () => {
    const steps = onboardingSteps(false);
    expect(stepAfter(steps, 'recovery')).toBeNull();
    expect(stepBefore(steps, 'basics')).toBeNull();
  });

  it('reports each Continue with a catalog value of onboarding.next', () => {
    const allowed = UI_ELEMENTS['onboarding.next'].values ?? [];
    for (const step of ONBOARDING_STEPS) expect(allowed).toContain(onboardingNextValue(step));
    expect(onboardingNextValue('photo')).toBe('photos');
  });
});

describe('username rules', () => {
  it('trims and lower-cases whatever is typed', () => {
    expect(normalizeUsername('  BrightLantern6751 ')).toBe('brightlantern6751');
  });

  it('accepts the backend format and explains every rejection', () => {
    for (const ok of ['abc', 'a.b_c', 'bright_', 'x'.repeat(30), '9lives']) expect(usernameFormatError(ok)).toBeNull();
    expect(usernameFormatError('ab')).toMatch(/at least 3/);
    expect(usernameFormatError('x'.repeat(31))).toMatch(/30 characters/);
    for (const bad of ['_abc', '.abc', 'abc.', 'a-b', 'a b', 'ab!']) expect(usernameFormatError(bad)).not.toBeNull();
  });

  it('maps every availability status to the inline line', () => {
    expect(usernameCheckMessage(checkFromResponse({ status: 'AVAILABLE' }))).toBe('Available');
    expect(usernameCheckMessage(checkFromResponse({ status: 'TAKEN' }))).toBe('Already taken');
    expect(usernameCheckMessage(checkFromResponse({ status: 'INVALID', reason: 'That handle is reserved' }))).toBe(
      'That handle is reserved'
    );
    expect(usernameCheckMessage(checkFromResponse({ status: 'CURRENT' }))).toBeNull();
  });

  it('a 429 asks the member to wait; a 400 shows its reason', () => {
    expect(usernameCheckMessage(checkFromError(sdkError(429, 'slow down', 'TOO_MANY_REQUESTS')))).toBe(
      'Too many checks, try again in a while.'
    );
    expect(usernameCheckMessage(checkFromError(sdkError(400, 'Username is too short')))).toBe('Username is too short');
  });

  it('disables Continue while invalid, taken or checking', () => {
    expect(canContinueUsername('ab', { kind: 'idle' })).toBe(false);
    expect(canContinueUsername('asha', { kind: 'checking' })).toBe(false);
    expect(canContinueUsername('asha', { kind: 'taken' })).toBe(false);
    expect(canContinueUsername('asha', { kind: 'invalid', reason: 'reserved' })).toBe(false);
    expect(canContinueUsername('asha', { kind: 'available' })).toBe(true);
    expect(canContinueUsername('asha', { kind: 'current' })).toBe(true);
    // Unchecked or a failed check: UpdateUsername decides.
    expect(canContinueUsername('asha', { kind: 'idle' })).toBe(true);
    expect(canContinueUsername('asha', { kind: 'rate-limited' })).toBe(true);
  });

  it('a 400 "already taken" is Already taken; "already set to that value" is nothing to do', () => {
    expect(updateUsernameFailure(sdkError(400, 'Username already taken', 'BAD_REQUEST'))).toEqual({ kind: 'taken' });
    expect(updateUsernameFailure(sdkError(400, 'Username already in use'))).toEqual({ kind: 'taken' });
    expect(updateUsernameFailure(sdkError(400, 'Username is already set to that value'))).toEqual({ kind: 'unchanged' });
    expect(updateUsernameFailure(sdkError(400, 'That username is reserved'))).toEqual({
      kind: 'error',
      message: 'That username is reserved',
    });
    expect(updateUsernameFailure(sdkError(500, ''))).toEqual({
      kind: 'error',
      message: 'We couldn’t save your username. Please try again.',
    });
  });
});

describe('password rules', () => {
  it('needs 12 characters with a letter, a number and a symbol, and a matching confirmation', () => {
    expect(passwordError('short1!', 'short1!')).toMatch(/12 characters/);
    expect(passwordError('123456789012!', '123456789012!')).toMatch(/letter/);
    expect(passwordError('longenough#pass', 'longenough#pass')).toMatch(/number/);
    expect(passwordError('longenough1pass', 'longenough1pass')).toMatch(/symbol/);
    expect(passwordError('longenough#pass1', 'longenough#pasS1')).toMatch(/don’t match/);
    expect(passwordError('longenough#pass1', 'longenough#pass1')).toBeNull();
    // No upper-case rule.
    expect(passwordError('all lower case 1!', 'all lower case 1!')).toBeNull();
  });

  it('a letter is any Unicode letter, a symbol is anything but a letter, number or whitespace', () => {
    expect(passwordError('пароль12345!', 'пароль12345!')).toBeNull();
    expect(passwordError('密码密码密码12345€', '密码密码密码12345€')).toBeNull();
    // Whitespace is not a symbol.
    expect(passwordError('long enough 123', 'long enough 123')).toMatch(/symbol/);
  });

  it('an all-digit entry is never a valid password', () => {
    expect(passwordError('123456', '123456')).not.toBeNull();
    expect(passwordError('123456789012345', '123456789012345')).not.toBeNull();
  });

  it('409 PASSWORD_ALREADY_SET counts as done; 400 shows the policy', () => {
    expect(setPasswordFailure(sdkError(409, 'A password is already set', 'PASSWORD_ALREADY_SET'))).toEqual({
      kind: 'already-set',
    });
    const policy = setPasswordFailure(sdkError(400, 'Password does not conform to policy', 'BAD_REQUEST'));
    expect(policy.kind).toBe('error');
    expect(policy.kind === 'error' && policy.message).toMatch(/At least 12 characters, with a letter, a number and a symbol\./);
  });
});

describe('sign-in options', () => {
  it('a closed Google sheet is a dismiss, not an error', () => {
    expect(isProviderCancel(new Error('Google sign-in was cancelled.'))).toBe(true);
    expect(isProviderCancel(new Error('Could not reach Google sign-in.'))).toBe(false);
  });
});

describe('adding a passkey that restores messages (5.3)', () => {
  const deps = (over: Partial<PasskeySetupDeps> = {}): PasskeySetupDeps => ({
    initialize: vi.fn(async () => undefined),
    records: vi.fn(async () => ({ activeEpoch: 1, records: [], holdsActiveKey: true })),
    listPasskeyIds: vi.fn(async () => []),
    knownIds: vi.fn(() => []),
    canCreate: vi.fn(async () => true),
    createPasskey: vi.fn(async () => ({ credentialId: 'new-1', largeBlobSupported: true })),
    storeKey: vi.fn(async (ids: string | string[]) => ({ result: 'written' as const, credentialId: typeof ids === 'string' ? ids : ids[0] })),
    recordSignInOnly: vi.fn(async () => undefined),
    rememberPasskey: vi.fn(),
    hasActivation: vi.fn(() => true),
    notice: vi.fn(),
    confirm: vi.fn(async () => true),
    ...over,
  });

  it('with the tap’s activation left (Chrome), stores the key at once with the reason inline, no extra step', async () => {
    const d = deps();
    let noticeDuringPrompt: unknown;
    d.storeKey = vi.fn(async (ids: string | string[]) => {
      noticeDuringPrompt = vi.mocked(d.notice).mock.calls.at(-1)?.[0];
      return { result: 'written' as const, credentialId: typeof ids === 'string' ? ids : ids[0] };
    });
    await expect(setUpRestorePasskey(d)).resolves.toEqual({ kind: 'protected', credentialId: 'new-1' });
    expect(d.initialize).toHaveBeenCalled();
    expect(d.createPasskey).toHaveBeenCalledTimes(1);
    expect(d.rememberPasskey).toHaveBeenCalledWith('new-1');
    expect(d.confirm).not.toHaveBeenCalled();
    expect(d.storeKey).toHaveBeenCalledTimes(1);
    expect(d.storeKey).toHaveBeenCalledWith('new-1');
    expect(noticeDuringPrompt).toBe(RECOVERY_COPY.saving);
    expect(RECOVERY_COPY.saving).toBe('Saving your messages to this passkey, so they open on your other devices.');
    expect(vi.mocked(d.notice).mock.calls.at(-1)?.[0]).toBeNull();
  });

  it('without activation (Safari, or no userActivation), waits for one tap on the inline save step', async () => {
    const d = deps({ hasActivation: vi.fn(() => false) });
    await expect(setUpRestorePasskey(d)).resolves.toEqual({ kind: 'protected', credentialId: 'new-1' });
    expect(d.confirm).toHaveBeenCalledTimes(1);
    expect(d.confirm).toHaveBeenCalledWith(RECOVERY_COPY.secondPrompt);
    expect(RECOVERY_COPY.secondPrompt).toMatch(/One more .* saves your messages to this passkey, so they open on your other devices\./);
    expect(RECOVERY_COPY.saveButton).toBe('Save messages to this passkey');
    expect(vi.mocked(d.confirm).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(d.storeKey).mock.invocationCallOrder[0]);
    expect(d.storeKey).toHaveBeenCalledTimes(1);
    expect(d.storeKey).toHaveBeenCalledWith('new-1');
  });

  it('an immediate attempt refused with NotAllowedError falls back to the inline save step once', async () => {
    const storeKey = vi
      .fn()
      .mockResolvedValueOnce({ result: 'cancelled' as const, credentialId: null })
      .mockResolvedValueOnce({ result: 'written' as const, credentialId: 'new-1' });
    const d = deps({ storeKey });
    await expect(setUpRestorePasskey(d)).resolves.toEqual({ kind: 'protected', credentialId: 'new-1' });
    expect(d.confirm).toHaveBeenCalledTimes(1);
    expect(storeKey).toHaveBeenCalledTimes(2);

    // Closed again after the tap: no third attempt, the passkey signs in but doesn't restore yet.
    const twice = vi.fn(async () => ({ result: 'cancelled' as const, credentialId: null }));
    const again = deps({ storeKey: twice });
    await expect(setUpRestorePasskey(again)).resolves.toEqual({ kind: 'not-stored', credentialId: 'new-1' });
    expect(again.confirm).toHaveBeenCalledTimes(1);
    expect(twice).toHaveBeenCalledTimes(2);
  });

  it('"Not now" on the inline save step after a refused attempt keeps "doesn’t restore yet"', async () => {
    const storeKey = vi.fn(async () => ({ result: 'cancelled' as const, credentialId: null }));
    const d = deps({ storeKey, confirm: vi.fn(async () => false) });
    await expect(setUpRestorePasskey(d)).resolves.toEqual({ kind: 'not-stored', credentialId: 'new-1' });
    expect(storeKey).toHaveBeenCalledTimes(1);
  });

  it('is idempotent in recovery: an account with a restore passkey is not prompted', async () => {
    const d = deps({
      listPasskeyIds: vi.fn(async () => ['a']),
      records: vi.fn(async () => ({ activeEpoch: 2, records: [{ epoch: 2, method: 'PASSKEY_BLOB' as const, wrapId: 'a' }], holdsActiveKey: true })),
    });
    await expect(setUpRestorePasskey(d)).resolves.toEqual({ kind: 'protected' });
    expect(d.createPasskey).not.toHaveBeenCalled();
    expect(d.storeKey).not.toHaveBeenCalled();
  });

  it('"Signs in only" passkeys never count: recovery still creates one that restores', async () => {
    const d = deps({
      listPasskeyIds: vi.fn(async () => ['a']),
      records: vi.fn(async () => ({ activeEpoch: 1, records: [{ epoch: 1, method: 'PASSKEY_SIGNIN_ONLY' as const, wrapId: 'a' }], holdsActiveKey: true })),
      knownIds: vi.fn(() => ['a']),
    });
    await expect(setUpRestorePasskey(d)).resolves.toMatchObject({ kind: 'protected' });
    expect(d.createPasskey).toHaveBeenCalled();
  });

  it('reuses a passkey this browser knows instead of creating a duplicate (targeted write)', async () => {
    const d = deps({ listPasskeyIds: vi.fn(async () => ['b/x+', 'other']), knownIds: vi.fn(() => ['b_x-']) });
    await expect(setUpRestorePasskey(d, 'add')).resolves.toEqual({ kind: 'protected', credentialId: 'b/x+' });
    expect(d.createPasskey).not.toHaveBeenCalled();
    expect(d.storeKey).toHaveBeenCalledWith('b/x+');
  });

  it('on a refused duplicate, says so and uses a picker limited to this account’s passkeys', async () => {
    const d = deps({
      listPasskeyIds: vi.fn(async () => ['a', 'b']),
      createPasskey: vi.fn(async () => Promise.reject(Object.assign(new Error('dup'), { name: 'InvalidStateError' }))),
    });
    await expect(setUpRestorePasskey(d, 'add')).resolves.toMatchObject({ kind: 'protected' });
    expect(d.notice).toHaveBeenCalledWith(`${RECOVERY_COPY.duplicate()} ${RECOVERY_COPY.saving}`);
    expect(d.confirm).not.toHaveBeenCalled();
    expect(d.storeKey).toHaveBeenCalledWith(['a', 'b']);
    expect(RECOVERY_COPY.duplicate()).toMatch(/already has a passkey for this account, so we’ll use it\./);
  });

  it('never shows an empty picker or creates where the device can’t', async () => {
    const d = deps({ canCreate: vi.fn(async () => false) });
    await expect(setUpRestorePasskey(d)).resolves.toEqual({ kind: 'unsupported' });
    expect(d.createPasskey).not.toHaveBeenCalled();
    expect(d.storeKey).not.toHaveBeenCalled();

    const dup = deps({ createPasskey: vi.fn(async () => Promise.reject(Object.assign(new Error('dup'), { name: 'PasskeyAlreadyExists' }))) });
    await expect(setUpRestorePasskey(dup)).resolves.toMatchObject({ kind: 'error' });
    expect(dup.storeKey).not.toHaveBeenCalled();
  });

  it('records "Signs in only" when the new passkey can’t store data, without a second prompt', async () => {
    const d = deps({ createPasskey: vi.fn(async () => ({ credentialId: 'gpm', largeBlobSupported: false })) });
    await expect(setUpRestorePasskey(d)).resolves.toEqual({ kind: 'signs-in-only', credentialId: 'gpm' });
    expect(d.recordSignInOnly).toHaveBeenCalledWith('gpm');
    expect(d.storeKey).not.toHaveBeenCalled();
  });

  it('a declined or cancelled second prompt leaves a sign-in passkey that doesn’t restore yet', async () => {
    const declined = deps({ hasActivation: vi.fn(() => false), confirm: vi.fn(async () => false) });
    await expect(setUpRestorePasskey(declined)).resolves.toEqual({ kind: 'not-stored', credentialId: 'new-1' });
    expect(declined.storeKey).not.toHaveBeenCalled();
    await expect(
      setUpRestorePasskey(deps({ storeKey: vi.fn(async () => ({ result: 'cancelled' as const, credentialId: null })) }))
    ).resolves.toEqual({ kind: 'not-stored', credentialId: 'new-1' });
  });

  it('a cancelled creation sheet is cancelled, not an error', async () => {
    const cancel = Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' });
    await expect(setUpRestorePasskey(deps({ createPasskey: vi.fn(async () => Promise.reject(cancel)) }))).resolves.toEqual({
      kind: 'cancelled',
    });
    expect(isCancelError({ name: 'PasskeyRegistrationCanceled' })).toBe(true);
  });

  it('never throws: a failed device registration is an error result', async () => {
    const d = deps({ initialize: vi.fn(async () => Promise.reject(new Error('offline'))) });
    await expect(setUpRestorePasskey(d)).resolves.toMatchObject({ kind: 'error' });
  });
});

