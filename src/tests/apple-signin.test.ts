import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Web Sign in with Apple runs Sign in with Apple JS in a popup on the page, then the same
 * custom-auth sign-in as Google. It must NOT redirect to the Cognito Hosted UI, which is not
 * provisioned (`signInWithRedirect({ provider: 'Apple' })` could never work).
 */

const { authSocial, signIn, confirmSignIn, signInWithRedirect, requestAppleIdToken } = vi.hoisted(() => ({
  authSocial: vi.fn(),
  signIn: vi.fn(),
  confirmSignIn: vi.fn(),
  signInWithRedirect: vi.fn(),
  requestAppleIdToken: vi.fn(),
}));

vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn() } }));
vi.mock('aws-amplify/auth', () => ({
  associateWebAuthnCredential: vi.fn(),
  confirmResetPassword: vi.fn(),
  confirmSignIn,
  confirmUserAttribute: vi.fn(),
  fetchAuthSession: vi.fn(),
  fetchUserAttributes: vi.fn(),
  resetPassword: vi.fn(),
  signIn,
  signInWithRedirect,
  signOut: vi.fn(),
  updateUserAttribute: vi.fn(),
}));
vi.mock('../api/identity', () => ({ IdentityApi: { authSocial } }));
vi.mock('../lib/apple-identity', () => ({ requestAppleIdToken }));

import { initializeCognitoAuth } from '../lib/cognito-auth';
import { appleRedirectUri, appleServicesId } from '../utils/env.config';

const APPLE_ID_TOKEN = 'apple.id.token';
const APPLE_CODE = 'apple-authorization-code';

function auth() {
  return initializeCognitoAuth({
    userPoolId: 'ap-south-1_pool',
    clientId: 'client-id',
    region: 'ap-south-1',
    cognitoDomain: '',
    cognitoRedirectSignIn: '',
    cognitoRedirectSignOut: '',
  });
}

beforeEach(() => {
  confirmSignIn.mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('Apple sign-in (web)', () => {
  it('gets the token in-page, signs in as signInUsername and answers the first challenge with it', async () => {
    requestAppleIdToken.mockResolvedValue({ idToken: APPLE_ID_TOKEN, authorizationCode: APPLE_CODE });
    authSocial.mockResolvedValue({ status: 'SUCCESS', userId: 'sub-1', signInUsername: 'cognito-user-1' });

    await auth().signInWithApple();

    expect(requestAppleIdToken).toHaveBeenCalledWith(appleServicesId, appleRedirectUri);
    expect(authSocial).toHaveBeenCalledWith('APPLE', APPLE_ID_TOKEN, APPLE_CODE);
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith({
      username: 'cognito-user-1',
      options: { authFlowType: 'CUSTOM_WITHOUT_SRP' },
    });
    expect(confirmSignIn).toHaveBeenCalledTimes(1);
    expect(confirmSignIn).toHaveBeenCalledWith({
      challengeResponse: JSON.stringify({ provider: 'apple', token: APPLE_ID_TOKEN }),
    });
  });

  it('never uses the Hosted UI redirect flow', async () => {
    requestAppleIdToken.mockResolvedValue({ idToken: APPLE_ID_TOKEN });
    authSocial.mockResolvedValue({ status: 'SUCCESS', signInUsername: 'cognito-user-1' });

    await auth().signInWithApple();

    expect(signInWithRedirect).not.toHaveBeenCalled();
    expect(authSocial).toHaveBeenCalledWith('APPLE', APPLE_ID_TOKEN, undefined);
  });

  it('stops with the "not linked" error when no account is linked to the Apple ID', async () => {
    requestAppleIdToken.mockResolvedValue({ idToken: APPLE_ID_TOKEN });
    authSocial.mockResolvedValue({ status: 'SUCCESS' });

    await expect(auth().signInWithApple()).rejects.toThrow(
      'No OneHook account is linked to this Apple account. Sign in with your phone number, then link Apple from your profile.'
    );
    expect(signIn).not.toHaveBeenCalled();
    expect(confirmSignIn).not.toHaveBeenCalled();
  });

  it('handles the real 400 unlinked response while preserving account deletion refusals', async () => {
    requestAppleIdToken.mockResolvedValue({ idToken: APPLE_ID_TOKEN });
    authSocial.mockRejectedValueOnce({
      $metadata: { httpStatusCode: 400 }, code: 'BAD_REQUEST',
      error: 'Account not found. Please register with a phone number first.',
    });
    await expect(auth().signInWithApple()).rejects.toThrow(/link Apple from your profile/);
    const refusal = { $metadata: { httpStatusCode: 400 }, code: 'ACCOUNT_DELETING' };
    authSocial.mockRejectedValueOnce(refusal);
    await expect(auth().signInWithApple()).rejects.toBe(refusal);
    expect(signIn).not.toHaveBeenCalled();
  });

  it('does not start a Cognito sign-in when the popup is cancelled', async () => {
    requestAppleIdToken.mockRejectedValue(new Error('Apple sign-in was cancelled.'));

    await expect(auth().signInWithApple()).rejects.toThrow('Apple sign-in was cancelled.');
    expect(authSocial).not.toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('fails when the trigger rejects the token', async () => {
    requestAppleIdToken.mockResolvedValue({ idToken: APPLE_ID_TOKEN });
    authSocial.mockResolvedValue({ status: 'SUCCESS', signInUsername: 'cognito-user-1' });
    confirmSignIn.mockResolvedValue({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE' } });

    await expect(auth().signInWithApple()).rejects.toThrow('Apple sign-in failed. Please try again.');
  });
});
