import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifySignInSecret, showsSignInSecretAsCode } from '../lib/sign-in-secret';

vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn() } }));
vi.mock('aws-amplify/auth', () => ({}));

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

describe('getAvailableFirstFactors (Cognito InitiateAuth USER_AUTH probe)', () => {
  const config = {
    userPoolId: 'ap-south-1_pool',
    clientId: 'client-id',
    region: 'ap-south-1',
    cognitoDomain: '',
    cognitoRedirectSignIn: '',
    cognitoRedirectSignOut: '',
  };
  const reply = (status: number, body: unknown) =>
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/x-amz-json-1.1' } })
    );

  afterEach(() => vi.restoreAllMocks());

  it('asks without PREFERRED_CHALLENGE and returns AvailableChallenges, discarding the Session', async () => {
    const fetchSpy = reply(200, {
      ChallengeName: 'SELECT_CHALLENGE',
      AvailableChallenges: ['PASSWORD_SRP', 'PASSWORD', 'WEB_AUTHN'],
      Session: 'secret-session',
    });
    const factors = await initializeCognitoAuth(config).getAvailableFirstFactors('+919876548886');
    expect(factors).toEqual(['PASSWORD_SRP', 'PASSWORD', 'WEB_AUTHN']);

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://cognito-idp.ap-south-1.amazonaws.com/');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': 'AWSCognitoIdentityProviderService.InitiateAuth',
    });
    expect(JSON.parse(String(init.body))).toEqual({
      AuthFlow: 'USER_AUTH',
      ClientId: 'client-id',
      AuthParameters: { USERNAME: '+919876548886' },
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('a user without a passkey has no WEB_AUTHN', async () => {
    reply(200, { ChallengeName: 'SELECT_CHALLENGE', AvailableChallenges: ['PASSWORD_SRP', 'PASSWORD'], Session: 's' });
    expect(await initializeCognitoAuth(config).getAvailableFirstFactors('a@b.co')).toEqual(['PASSWORD_SRP', 'PASSWORD']);
  });

  it('throws an error named after the Cognito type (UserNotFoundException)', async () => {
    reply(400, { __type: 'com.amazonaws.cognito#UserNotFoundException', message: 'User does not exist.' });
    await expect(initializeCognitoAuth(config).getAvailableFirstFactors('nobody@b.co')).rejects.toMatchObject({
      name: 'UserNotFoundException',
      message: 'User does not exist.',
    });
  });
});
