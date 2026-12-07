import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { MEDIA_DEVICE_COPY, friendlyCallError, mediaDeviceError } from '../lib/call-errors';
import { PERMISSIONS_POLICY } from '../../infra/stacks/constants';

/** Parses `feature=(allowlist), …` into a map. */
function parsePolicy(policy: string): Map<string, string> {
  return new Map(
    policy.split(',').map((entry) => {
      const [feature, allow] = entry.trim().split('=');
      return [feature, allow];
    })
  );
}

describe("the site's Permissions-Policy", () => {
  it('lets the site itself use the camera, microphone, screen sharing and location', () => {
    const policy = parsePolicy(PERMISSIONS_POLICY);
    // "()" switches a feature off for the site itself: every call then failed with "Permission denied".
    for (const feature of ['camera', 'microphone', 'display-capture', 'geolocation']) {
      expect(policy.get(feature), feature).toBe('(self)');
    }
  });

  it('is the header CloudFront sends (no other value is hard-coded in the stack)', () => {
    const stack = readFileSync(new URL('../../infra/stacks/frontend-stack.ts', import.meta.url), 'utf8');
    expect(stack).toMatch(/header: 'Permissions-Policy',\s*value: PERMISSIONS_POLICY/);
    expect(stack).not.toMatch(/microphone=\(\)|camera=\(\)/);
  });
});

describe('a camera or microphone the browser refuses', () => {
  const domError = (name: string, message: string) => Object.assign(new Error(message), { name });

  it('says what to do, never the browser\u2019s "Permission denied"', () => {
    const denied = domError('NotAllowedError', 'Permission denied');
    expect(friendlyCallError(denied)).toBe(MEDIA_DEVICE_COPY.blocked);
    expect(friendlyCallError(denied)).not.toContain('Permission denied');
  });

  it('tells a missing device and a busy one apart', () => {
    expect(mediaDeviceError(domError('NotFoundError', 'Requested device not found'))).toBe(MEDIA_DEVICE_COPY.missing);
    expect(mediaDeviceError(domError('NotReadableError', 'Could not start video source'))).toBe(MEDIA_DEVICE_COPY.busy);
  });

  it('leaves every other error as it was', () => {
    expect(mediaDeviceError(new Error('The call ended before it was set up.'))).toBeNull();
    expect(friendlyCallError(new Error('The call ended before it was set up.'))).toBe('The call ended before it was set up.');
  });
});
