/**
 * Which kind of device this browser runs on, for the `device` field of the call `capabilities`
 * control message (§11), and how the share banners name the other person's device. Pure: the
 * navigator fields are passed in, so it runs under Node.
 */
import type { DeviceKind } from './call-session';

export interface NavigatorLike {
  userAgent?: string;
  maxTouchPoints?: number;
  userAgentData?: { mobile?: boolean } | null;
}

/**
 * phone / tablet / computer from the user agent. iPadOS Safari reports a Mac user agent, so a "Mac"
 * with a multi-touch screen is a tablet. Android without "Mobile" is a tablet (Chrome's convention).
 */
export function detectDeviceKind(nav: NavigatorLike | null | undefined): DeviceKind {
  const ua = nav?.userAgent ?? '';
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua)) return 'tablet';
  if (/Macintosh/i.test(ua) && (nav?.maxTouchPoints ?? 0) > 1) return 'tablet';
  if (/iPhone|iPod|Windows Phone|Mobile/i.test(ua)) return 'phone';
  if (/Android/i.test(ua)) return 'tablet';
  if (nav?.userAgentData?.mobile) return 'phone';
  return 'computer';
}

/** "their phone" / "their tablet" / "their computer", or "their device" when the peer did not say. */
export function peerDeviceLabel(device: DeviceKind | null | undefined): string {
  return device ? `their ${device}` : 'their device';
}
