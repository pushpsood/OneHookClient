import { describe, expect, it } from 'vitest';
import { GraphQLOperationError } from '../api/graphql-error';
import { friendlyCallError, throttledCallCopy } from '../lib/call-errors';

// A throttled call used to say "try again in a little while". The backend now sends the exact wait
// (errorInfo.retryAfterSeconds), and the caller is told how long and until what time.
describe('throttled call copy', () => {
  const now = new Date(2026, 11, 11, 15, 7, 20); // 3:07:20 PM local

  it('says the wait in minutes (rounded up) and the time a call goes through', () => {
    const at = new Date(2026, 11, 11, 15, 46).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
    expect(throttledCallCopy(38 * 60 + 20, now)).toBe(
      `Too many unanswered calls. You can call again in 39 minutes, at ${at}. You can still send a message.`
    );
  });

  it('says seconds when it is under a minute', () => {
    expect(throttledCallCopy(45, now)).toBe(
      'Too many unanswered calls. You can call again in 45 seconds. You can still send a message.'
    );
    expect(throttledCallCopy(1, now)).toContain('in 1 second.');
  });

  it('says one hour for a full window', () => {
    expect(throttledCallCopy(3600, now)).toContain('in 1 hour, at');
    expect(throttledCallCopy(61, now)).toContain('in 2 minutes, at');
  });

  it('is what a Throttled startCall shows', () => {
    const err = new GraphQLOperationError('Too many unanswered calls.', 'Throttled', {
      retryAfterSeconds: 45,
    });
    expect(friendlyCallError(err)).toContain('in 45 seconds');
  });

  it('falls back to the general copy without a wait (an older backend)', () => {
    expect(friendlyCallError(new GraphQLOperationError('x', 'Throttled'))).toBe(
      'Too many call attempts just now. Send a message, or try again in a little while.'
    );
  });
});
