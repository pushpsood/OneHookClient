import { afterEach, expect, it, vi } from 'vitest';
import { sdkClient } from '../api/sdk-client';
import { ProfileApi } from '../api/profile';
import { toUserProfile } from '../lib/profile-model';
import { requireSaveReceipt } from '../lib/profile-receipt';
import { matchingCondition, promotePhoto, sameDraft } from '../features/profile/profile-photos';

afterEach(() => vi.restoreAllMocks());

// Exercise the installed client through serialization, HTTP middleware and deserialization.
function captureRequests() {
  const writes: unknown[] = [];
  const old = 'media/member/chat/a.jpg';
  const chosen = 'media/member/matching/b.jpg';
  const target = 'media/member/chat/b.jpg';
  let promoted = false;
  vi.spyOn(sdkClient.config.requestHandler, 'handle').mockImplementation(async request => {
    if (request.method !== 'GET') {
      const body = JSON.parse(request.body);
      writes.push({ method: request.method, path: request.path, body });
      promoted = body.promotePicture === chosen;
    }
    const avatarKey = promoted ? target : old;
    const json = request.method === 'GET' ? {
      chat: { userId: 'member', avatarKey, fieldModerationStatus: { [avatarKey]: 'APPROVED' } },
      matching: {
        userId: 'member', status: 'DRAFT', editToken: promoted ? 'draft@2' : 'draft@1',
        pictures: [avatarKey, promoted ? 'media/member/matching/a.jpg' : chosen], moderationStatus: 'APPROVED',
      },
    } : { status: 'DRAFT', lastEditedAt: 2, editToken: 'draft@2' };
    return { response: { statusCode: 200, headers: {}, body: new Response(JSON.stringify(json)).body } };
  });
  return { writes, chosen, target };
}

it('serializes creation and owner edit conditions and recovers both response tokens', async () => {
  const { writes } = captureRequests();
  const first = toUserProfile({ chat: { userId: 'member' } });
  await ProfileApi.upsertMatching({ bio: 'First draft', ...matchingCondition(first) });
  const owner = toUserProfile(await ProfileApi.getMine());
  expect(owner.editToken).toBe('draft@1');
  const saved = await ProfileApi.upsertMatching({ height: 173, ...matchingCondition(owner) });
  expect(saved.editToken).toBe('draft@2');
  expect(writes).toEqual([
    { method: 'PUT', path: '/profile/matching', body: { bio: 'First draft', editToken: 'new', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) } },
    { method: 'PUT', path: '/profile/matching', body: { height: 173, editToken: 'draft@1' } },
  ]);
});

it('sends one atomic MATCHING promotion with the owner token and reads back both slots', async () => {
  const { writes, chosen, target } = captureRequests();
  const owner = toUserProfile(await ProfileApi.getMine());
  const saved = await promotePhoto(owner, chosen, async () => true, () => {});
  expect(writes).toEqual([{
    method: 'PUT', path: '/profile/matching', body: { promotePicture: chosen, editToken: 'draft@1' },
  }]);
  expect(saved?.user).toMatchObject({ editToken: 'draft@2', avatarKey: target, pictures: [target, 'media/member/matching/a.jpg'] });
});

it('keeps explicit clears, activation tokens and signed passes on the v3 wire', async () => {
  const { StateApi } = await import('../api/state');
  const { SwipeApi } = await import('../api/rest');
  const { writes } = captureRequests();
  await ProfileApi.upsertMatching({ editToken: 'draft@1', bio: '', smokingStatus: '' });
  await ProfileApi.upsertChat({ editToken: 'chat@3', clearAvatar: true });
  await StateApi.enableMatching('draft@2');
  await SwipeApi.pass('peer', undefined, 'signed-view');
  expect(writes).toEqual([
    { method: 'PUT', path: '/profile/matching', body: { editToken: 'draft@1', clearFields: ['bio', 'smokingStatus'] } },
    { method: 'PUT', path: '/profile/chat', body: { editToken: 'chat@3', clearAvatar: true } },
    { method: 'POST', path: '/state/matching/enable', body: { editToken: 'draft@2' } },
    { method: 'POST', path: '/matching/swipe', body: { targetId: 'peer', direction: 'LEFT', viewPass: 'signed-view' } },
  ]);
});

it('binds a restart to the current erasure and only accepts a receipt for that creation', async () => {
  const { writes } = captureRequests();
  const owner = (editToken: string) => toUserProfile({ chat: { userId: 'member', editToken } });
  const restarted = owner('chat-revision~new:after-erasure');
  expect(sameDraft(owner('old'), restarted)).toBe(false);
  expect(sameDraft(restarted, owner('revised~new:after-erasure'))).toBe(true);
  expect(sameDraft(restarted, owner('revised~new:later-erasure'))).toBe(false);
  await ProfileApi.upsertMatching({ bio: 'Fresh start', smokingStatus: '', ...matchingCondition(restarted) });
  expect(writes).toEqual([{
    method: 'PUT', path: '/profile/matching',
    body: { bio: 'Fresh start', editToken: 'new:after-erasure', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) },
  }]);
  const command = { ...matchingCondition(restarted), operationId: 'attempt' };
  const receipt = { editToken: 'draft@1', baseEditToken: command.editToken, operationId: 'attempt' };
  expect(() => requireSaveReceipt(command, receipt)).not.toThrow();
  expect(() => requireSaveReceipt(command, { ...receipt, baseEditToken: 'new' })).toThrow();
});

it('keeps owner corrections separate and discards by ID without resending any rejected content', async () => {
  const item = {field:'bio', text:'private answer', id:'reject-1', scope:'MATCHING', reason:'REJECTED', expiresAt:4102444800};
  const sent: unknown[] = [];
  vi.spyOn(sdkClient.config.requestHandler, 'handle').mockImplementation(async request => {
    if (request.method === 'PUT') sent.push(JSON.parse(request.body));
    const data = request.method === 'GET' ? {
      chat:{userId:'member'}, matching:{userId:'member',status:'ACTIVE',bio:'Approved'}, privateSubmissions:[item,{...item,expiresAt:1}]
    } : {status:'ACTIVE',editToken:'draft@1',lastEditedAt:1};
    return { response: {statusCode:200, headers:{}, body:new Response(JSON.stringify(data)).body} };
  });
  const mine = toUserProfile(await ProfileApi.getMine());
  expect(mine.privateSubmissions).toEqual([item]);
  expect(mine.bio).toBe('Approved');
  await ProfileApi.discardCorrection('MATCHING','draft@1','reject-1');
  expect(sent).toEqual([{editToken:'draft@1',discardSubmissionId:'reject-1'}]);
});
