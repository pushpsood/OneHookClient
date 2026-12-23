// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StateApi } from '../api/state';
import { RecoveryHandler } from '../api/recovery-handler';
import { errorCode, errorStatus } from '../lib/api-errors';

// Use the real locked SDK, including the serializer and deserializer. Stop at the HTTP boundary.
vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: async () => ({ tokens: { idToken: 'fixture.token.value' } }),
}));

function reply(data: unknown, statusCode = 200) {
  return {
    response: {
      statusCode,
      headers: { 'content-type': 'application/json' },
      body: new Response(JSON.stringify(data)).body,
    },
  } as Awaited<ReturnType<RecoveryHandler['handle']>>;
}

afterEach(() => vi.restoreAllMocks());
describe('authenticated username request wire format', () => {
  it('sends the reviewed ID only for a replacement and leaves sender identity to Cognito', async () => {
    const transport = vi
      .spyOn(RecoveryHandler.prototype, 'handle')
      .mockImplementation(async () => reply({ status: 'REQUEST_SENT' }));
    await StateApi.sendHookRequest('alex');
    await StateApi.sendHookRequest('priya', 'reviewed-id');
    const [first, replacement] = transport.mock.calls.map(([request]) => request);
    expect(first.path).toBe('/state/hook-requests');
    expect(first.method).toBe('POST');
    expect(first.headers.Authorization).toBe('Bearer fixture.token.value');
    expect(JSON.parse(first.body)).toEqual({ username: 'alex' });
    expect(JSON.parse(replacement.body)).toEqual({
      username: 'priya',
      replaceRequestId: 'reviewed-id',
    });
  });
  it('preserves each incoming cursor, order, page pass and the unpaginated outgoing query', async () => {
    const transport = vi
      .spyOn(RecoveryHandler.prototype, 'handle')
      .mockResolvedValueOnce(
        reply({ direction: 'INCOMING', requests: [], chatViewPass: 'first', nextToken: 'a+/=b' })
      )
      .mockResolvedValueOnce(
        reply({
          direction: 'INCOMING',
          requests: [{ requestId: 'r', createdAt: 12, expiresAt: 0 }],
          chatViewPass: 'second',
        })
      )
      .mockResolvedValueOnce(reply({ direction: 'OUTGOING', requests: [] }));
    const first = await StateApi.listIncomingRequests({ sort: 'OLDEST' });
    const second = await StateApi.listIncomingRequests({
      sort: 'OLDEST',
      nextToken: first.nextToken,
    });
    await StateApi.listOutgoingRequests();
    expect(first).toMatchObject({ chatViewPass: 'first', nextToken: 'a+/=b' });
    expect(second).toMatchObject({
      chatViewPass: 'second',
      requests: [{ requestId: 'r', expiresAt: 0 }],
    });
    expect(second.nextToken).toBeUndefined();
    expect(transport.mock.calls.map(([request]) => request.query)).toEqual([
      { direction: 'INCOMING', sort: 'OLDEST' },
      { direction: 'INCOMING', sort: 'OLDEST', nextToken: 'a+/=b' },
      { direction: 'OUTGOING' },
    ]);
  });
  it.each(['HOOK_REQUEST_CHANGED', 'HOOK_REQUEST_DAILY_LIMIT'])(
    'keeps %s available for recovery',
    async (code) => {
      vi.spyOn(RecoveryHandler.prototype, 'handle').mockResolvedValueOnce(
        reply({ error: 'Conflict', code }, 409)
      );
      const err = await StateApi.sendHookRequest('priya', 'reviewed-id').catch((e) => e);
      expect(errorStatus(err)).toBe(409);
      expect(errorCode(err)).toBe(code);
    }
  );
});
