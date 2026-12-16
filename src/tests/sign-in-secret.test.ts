import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifySignInSecret, showsSignInSecretAsCode } from '../lib/sign-in-secret';

const amplify = vi.hoisted(() => ({ signIn: vi.fn() }));
vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn() } }));
vi.mock('aws-amplify/auth', () => ({ signIn: amplify.signIn }));

import { initializeCognitoAuth } from '../lib/cognito-auth';

describe('classifySignInSecret (code step: code or password)', () => {
  it('all ASCII digits, after trimming and removing inner spaces, is the code', () => {
    expect(classifySignInSecret('123456')).toEqual({ kind: 'code', code: '123456' });
    expect(classifySignInSecret('  123456 ')).toEqual({ kind: 'code', code: '123456' });
    expect(classifySignInSecret('123 456')).toEqual({ kind: 'code', code: '123456' });
    expect(classifySignInSecret('1')).toEqual({ kind: 'code', code: '1' });
  });

  it('anything else is the password, passed on untrimmed', () => {
    expect(classifySignInSecret('Secret-pass1')).toEqual({ kind: 'password', password: 'Secret-pass1' });
    expect(classifySignInSecret(' padded pass1! ')).toEqual({ kind: 'password', password: ' padded pass1! ' });
    expect(classifySignInSecret('12345a')).toEqual({ kind: 'password', password: '12345a' });
    expect(classifySignInSecret('123-456')).toEqual({ kind: 'password', password: '123-456' });
    // Non-ASCII digits are not a code.
    expect(classifySignInSecret('١٢٣٤٥٦')).toEqual({ kind: 'password', password: '١٢٣٤٥٦' });
  });

  it('empty or whitespace only is empty', () => {
    expect(classifySignInSecret('')).toEqual({ kind: 'empty' });
    expect(classifySignInSecret('   ')).toEqual({ kind: 'empty' });
  });

  it('the box shows a code (empty, digits, spaces) and masks anything else', () => {
    expect(showsSignInSecretAsCode('')).toBe(true);
    expect(showsSignInSecretAsCode('123 45')).toBe(true);
    expect(showsSignInSecretAsCode('123a')).toBe(false);
    expect(showsSignInSecretAsCode('!')).toBe(false);
  });
});

describe('password sign-in (no USER_AUTH probe of what was typed)', () => {
  const config = {
    userPoolId: 'ap-south-1_pool',
    clientId: 'client-id',
    region: 'ap-south-1',
    cognitoDomain: '',
    cognitoRedirectSignIn: '',
    cognitoRedirectSignOut: '',
  };

  afterEach(() => vi.restoreAllMocks());

  it('uses USER_PASSWORD_AUTH, not USER_AUTH + PASSWORD_SRP', async () => {
    amplify.signIn.mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await initializeCognitoAuth(config).loginWithPassword('+919876548886', 'Correct-Horse-1!');
    expect(amplify.signIn).toHaveBeenCalledWith({
      username: '+919876548886',
      password: 'Correct-Horse-1!',
      options: { authFlowType: 'USER_PASSWORD_AUTH' },
    });
    // Nothing asks Cognito which first factors the account has.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('no longer offers a first-factor probe', () => {
    expect('getAvailableFirstFactors' in initializeCognitoAuth(config)).toBe(false);
  });
});
