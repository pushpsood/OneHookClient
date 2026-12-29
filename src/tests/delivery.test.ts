import { expect, it, vi } from 'vitest';
import { delivery } from '../api/delivery';

it('opens a private wake with the bound pair and serializes responses', async () => {
  const received = vi.fn();
  const fail = vi.fn();
  const query = vi.fn()
    .mockRejectedValueOnce(new Error('cut'))
    .mockResolvedValueOnce({openMatchDelivery: JSON.stringify({isTyping:false})});
  const subscription = delivery('onTypingIndicator', {matchId:'pair'}, query, received, fail);
  subscription.next({isTyping:true});
  subscription.next({isTyping:true,wake:'extra'});
  subscription.next({wake:'first'});
  subscription.next({wake:'second'});
  await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[0][1]).toEqual({matchId:'pair',kind:'TypingIndicator',wake:'first'});
  expect(fail).toHaveBeenCalledOnce();
  expect(received).toHaveBeenCalledWith({isTyping:false});
});

it('drops a pending private response and queued events when the subscription is closed', async () => {
  const received = vi.fn();
  let resolve!: (body: object) => void;
  const query = vi.fn().mockReturnValue(new Promise<object>(done => { resolve = done; }));
  const subscription = delivery('onKeyRecoveryUpdated', {targetDeviceId:'device'}, query, received, received);
  subscription.next({wake:'one'});
  subscription.next({wake:'two'});
  await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
  expect(query.mock.calls[0][1]).toEqual({wake:'one',device:'device',kind:'KeyRecoverySession'});
  subscription.close();
  resolve({openAccountDelivery:JSON.stringify({status:'ready'})});
  await new Promise(done => setTimeout(done,0));
  expect(query).toHaveBeenCalledOnce();
  expect(received).not.toHaveBeenCalled();
});
