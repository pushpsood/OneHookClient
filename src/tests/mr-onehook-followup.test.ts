import { describe, expect, it } from 'vitest';
import { parseMemberChatResponse, parseSessionDetail } from '../lib/mr-onehook-contract';
import { sharesInterest } from '../features/discovery/use-discovery-deck';

describe('Mr OneHook next steps', () => {
  const nextStep = { kind: 'discover', topics: ['ice cream'], code: 'A123456789', expiresAt: new Date(Date.now() + 60_000).toISOString() };
  it('handles translated responses, old clients, deleted sessions and malformed actions safely', () => {
    const response = parseMemberChatResponse({ reply: '¿Helado?', nextStep });
    expect(response.nextStep).toEqual(nextStep);
    expect(parseMemberChatResponse({ reply: 'Anything' }).nextStep).toBeUndefined();
    expect(parseMemberChatResponse({ nextStep: { ...nextStep, expiresAt: '2000-01-01' } }).nextStep).toBeUndefined();
    expect(parseMemberChatResponse({ nextStep: { ...nextStep, code: 'not-a-code' } }).nextStep?.code).toBeUndefined();
    expect(parseSessionDetail({})).toBeUndefined();
    const session = parseSessionDetail({ sessionId: 'test', messages: [
      { role: 'user', content: 'abc', nextStep }, { role: 'assistant', content: 'xyz', nextStep },
    ] });
    expect(session?.messages[0].nextStep).toBeUndefined();
    expect(session?.messages[1].nextStep).toEqual(nextStep);
  });

  it('requires specific interest evidence in the current batch', () => {
    expect(sharesInterest(['MUSIC'], ['jazz'])).toBe(false);
    expect(sharesInterest(['BOARD_GAMES'], ['board games'])).toBe(true);
    expect(sharesInterest(['FOOD'], ['ice cream'], 'I love icecreams after a walk')).toBe(true);
    expect(sharesInterest(['FOOD'], ['ice cream'], 'I do not like ice cream')).toBe(false);
    expect(sharesInterest(['FOOD'], ['ice cream'])).toBe(false);
    expect(sharesInterest([], ['art'], 'I love artichokes')).toBe(false);
  });
});
