import { describe, expect, it } from 'vitest';
import { parseMemberChatResponse, parseSessionDetail } from '../lib/mr-onehook-contract';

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

  it('keeps search topics available without a save code', () => {
    const step = { kind: 'browse', topics: ['ice cream', 'hiking'], expiresAt: nextStep.expiresAt };
    expect(parseMemberChatResponse({ reply: 'Show profiles', nextStep: step }).nextStep?.topics).toEqual(step.topics);
  });
});
