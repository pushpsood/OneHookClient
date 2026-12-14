import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Code sign-in per the auth-router protocol (OneHookBackend infra/lambdas/auth-router):
 * InitiateAuth CUSTOM_AUTH answers CHOOSE_DELIVERY and sends nothing; the app then answers
 * `{"send":"email"|"phone"}` with the same ClientMetadata, and only then is the code sent and asked
 * for. Resend repeats both calls. The code itself is answered as before.
 */

const { signIn, confirmSignIn } = vi.hoisted(() => ({ signIn: vi.fn(), confirmSignIn: vi.fn() }));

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
  signOut: vi.fn(),
  updateUserAttribute: vi.fn(),
}));

import { initializeCognitoAuth } from '../lib/cognito-auth';

const challenge = (name: string) => ({
  isSignedIn: false,
  nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE', additionalInfo: { challenge: name } },
});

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
  signIn.mockResolvedValue(challenge('CHOOSE_DELIVERY'));
  confirmSignIn.mockImplementation(async ({ challengeResponse }: { challengeResponse: string }) =>
    challengeResponse.startsWith('{')
      ? challenge(JSON.parse(challengeResponse).send === 'email' ? 'PROVIDE_EMAIL_OTP' : 'PROVIDE_PHONE_OTP')
      : { isSignedIn: true, nextStep: { signInStep: 'DONE' } }
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('requesting a sign-in code', () => {
  it.each([
    ['email', 'member@example.com', 'PROVIDE_EMAIL_OTP'],
    ['phone', '+15550001111', 'PROVIDE_PHONE_OTP'],
  ] as const)('%s: starts CUSTOM_AUTH, then answers {"send":"%s"} with the same clientMetadata', async (via, identifier, next) => {
    const result = await auth().requestOtp(identifier);

    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith({
      username: identifier,
      options: { authFlowType: 'CUSTOM_WITHOUT_SRP', clientMetadata: { authStrategy: via } },
    });
    expect(confirmSignIn).toHaveBeenCalledTimes(1);
    expect(confirmSignIn).toHaveBeenCalledWith({
      challengeResponse: JSON.stringify({ send: via }),
      options: {
        clientMetadata: via === 'phone' ? { authStrategy: 'phone', phoneNumber: identifier } : { authStrategy: 'email' },
      },
    });
    expect(signIn.mock.invocationCallOrder[0]).toBeLessThan(confirmSignIn.mock.invocationCallOrder[0]);
    // The caller gets the "enter the code" challenge, so the code step is shown.
    expect(result.nextStep.additionalInfo.challenge).toBe(next);
  });

  it('resend repeats both calls', async () => {
    const service = auth();
    await service.requestOtp('member@example.com');
    await service.requestOtp('member@example.com');

    expect(signIn).toHaveBeenCalledTimes(2);
    expect(confirmSignIn).toHaveBeenCalledTimes(2);
    for (const call of confirmSignIn.mock.calls) {
      expect(call[0]).toEqual({
        challengeResponse: JSON.stringify({ send: 'email' }),
        options: { clientMetadata: { authStrategy: 'email' } },
      });
    }
  });

  it('phone resend sends the typed number with the send answer again', async () => {
    const service = auth();
    await service.requestOtp('+12025550123');
    await service.requestOtp('+12025550123');

    expect(signIn).toHaveBeenCalledTimes(2);
    for (const call of signIn.mock.calls) {
      expect(call[0].options.clientMetadata).toEqual({ authStrategy: 'phone' });
    }
    expect(confirmSignIn).toHaveBeenCalledTimes(2);
    for (const call of confirmSignIn.mock.calls) {
      expect(call[0]).toEqual({
        challengeResponse: JSON.stringify({ send: 'phone' }),
        options: { clientMetadata: { authStrategy: 'phone', phoneNumber: '+12025550123' } },
      });
    }
  });

  it('email never sends a phoneNumber', async () => {
    const service = auth();
    await service.requestOtp('member@example.com');
    await service.requestOtp('member@example.com');
    for (const call of [...signIn.mock.calls, ...confirmSignIn.mock.calls]) {
      expect(call[0].options.clientMetadata).not.toHaveProperty('phoneNumber');
    }
  });

  it('the code is then answered as before', async () => {
    const service = auth();
    await service.requestOtp('+15550001111');
    const result = await service.confirmLogin('123456');

    expect(confirmSignIn).toHaveBeenLastCalledWith({ challengeResponse: '123456' });
    expect(result.isSignedIn).toBe(true);
  });

  it('sends nothing extra when the first challenge already asks for the code', async () => {
    signIn.mockResolvedValue(challenge('PROVIDE_PHONE_OTP'));
    await auth().requestOtp('+15550001111');
    expect(confirmSignIn).not.toHaveBeenCalled();
  });

  it('a failed InitiateAuth is not answered', async () => {
    signIn.mockRejectedValue(Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' }));
    await expect(auth().requestOtp('member@example.com')).rejects.toThrow('User does not exist.');
    expect(confirmSignIn).not.toHaveBeenCalled();
  });
});
