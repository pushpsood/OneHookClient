// @vitest-environment jsdom
/**
 * Sign-in setup email step (components/auth/AuthSetupWizard.tsx): the email is linked through Identity
 * (RequestEmailOtp, then LinkEmail), never written to Cognito by the client. An account whose Identity
 * profile already has an email skips straight to the passkey step.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/common/Toast';
import * as cognitoMod from '../lib/cognito-auth';
import { IdentityApi } from '../api/identity';

vi.mock('../lib/local-dev', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/local-dev')>()),
  isLocalDevHost: () => false,
}));

import { AuthSetupWizard } from '../components/auth/AuthSetupWizard';

const auth = { getCurrentUser: vi.fn() };

/** An SDK service exception as the Smithy client throws it: body fields copied on, placeholder message. */
function sdkError(status: number, body: { error: string; code: string }) {
  return Object.assign(new Error('UnknownError'), body, { $metadata: { httpStatusCode: status } });
}

beforeEach(() => {
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  auth.getCurrentUser.mockResolvedValue({ username: 'u1', email: '', sub: 'sub-1' });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWizard() {
  render(
    <MemoryRouter>
      <ToastProvider>
        <AuthSetupWizard />
      </ToastProvider>
    </MemoryRouter>
  );
}

async function submitEmail(address: string) {
  const input = await screen.findByPlaceholderText('you@example.com');
  fireEvent.change(input, { target: { value: ` ${address} ` } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue' })));
}

async function submitCode(code: string) {
  const input = await screen.findByPlaceholderText('000000');
  fireEvent.change(input, { target: { value: code } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Verify' })));
}

describe('auth setup: linking an email through Identity', () => {
  it('requests a code, then links with it, and moves on to the passkey step', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'sub-1' } as never);
    const request = vi
      .spyOn(IdentityApi, 'requestEmailOtp')
      .mockResolvedValue({ status: 'SENT' } as never);
    const link = vi.spyOn(IdentityApi, 'linkEmail').mockResolvedValue({} as never);
    renderWizard();

    await submitEmail('me@example.com');
    expect(request).toHaveBeenCalledWith('me@example.com');
    expect(await screen.findByText('We sent a verification code to me@example.com.')).toBeTruthy();

    await submitCode(' 123456 ');
    expect(link).toHaveBeenCalledWith('me@example.com', '123456');
    expect(await screen.findByRole('button', { name: 'Create Passkey' })).toBeTruthy();
  });

  it('skips the email step when Identity already has an email for the account', async () => {
    const getUser = vi
      .spyOn(IdentityApi, 'getUser')
      .mockResolvedValue({ userId: 'sub-1', email: 'linked@example.com' } as never);
    const request = vi.spyOn(IdentityApi, 'requestEmailOtp');
    renderWizard();

    expect(await screen.findByRole('button', { name: 'Create Passkey' })).toBeTruthy();
    expect(getUser).toHaveBeenCalledWith('sub-1');
    expect(screen.queryByPlaceholderText('you@example.com')).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('reads the linked email from Identity, not the Cognito claim', async () => {
    auth.getCurrentUser.mockResolvedValue({
      username: 'u1',
      email: 'stale@example.com',
      sub: 'sub-1',
    });
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'sub-1' } as never);
    renderWizard();

    expect(await screen.findByPlaceholderText('you@example.com')).toBeTruthy();
  });

  it('offers the email step when the Identity lookup fails', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockRejectedValue(new Error('network'));
    renderWizard();

    expect(await screen.findByPlaceholderText('you@example.com')).toBeTruthy();
  });

  it('a wrong code stays on the code step with Identity’s message', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'sub-1' } as never);
    vi.spyOn(IdentityApi, 'requestEmailOtp').mockResolvedValue({ status: 'SENT' } as never);
    vi.spyOn(IdentityApi, 'linkEmail').mockRejectedValue(
      sdkError(400, { error: 'Invalid OTP', code: 'BAD_REQUEST' })
    );
    renderWizard();

    await submitEmail('me@example.com');
    await submitCode('000001');
    await waitFor(() => expect(screen.getAllByText('Invalid OTP').length).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create Passkey' })).toBeNull();
  });

  it('maps Identity’s OTP codes to the shared code-refusal copy', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'sub-1' } as never);
    vi.spyOn(IdentityApi, 'requestEmailOtp').mockResolvedValue({ status: 'SENT' } as never);
    vi.spyOn(IdentityApi, 'linkEmail').mockRejectedValue(
      sdkError(400, { error: 'OTP expired or not requested', code: 'OTP_EXPIRED' })
    );
    renderWizard();

    await submitEmail('me@example.com');
    await submitCode('123456');
    await waitFor(() =>
      expect(
        screen.getAllByText('That code has expired. Request a new one.').length
      ).toBeGreaterThan(0)
    );
  });

  it('shows the server’s message when the code cannot be sent', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'sub-1' } as never);
    vi.spyOn(IdentityApi, 'requestEmailOtp').mockRejectedValue(
      sdkError(500, { error: 'Something went wrong on our side.', code: 'INTERNAL_ERROR' })
    );
    const link = vi.spyOn(IdentityApi, 'linkEmail');
    renderWizard();

    await submitEmail('me@example.com');
    await waitFor(() =>
      expect(screen.getAllByText('Something went wrong on our side.').length).toBeGreaterThan(0)
    );
    expect(screen.getByPlaceholderText('you@example.com')).toBeTruthy();
    expect(link).not.toHaveBeenCalled();
  });
});
