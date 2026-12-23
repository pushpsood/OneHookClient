/**
 * Features that cannot work when the web app runs on localhost, and how testers can try them instead.
 *
 * - Sign in with Apple: Apple only accepts registered https domains and return URLs; it rejects
 *   localhost outright.
 * - Passkeys: OneHook's Cognito passkeys belong to the relying party `onehook.club` (both stages), and
 *   browsers only create or use a passkey on a page of that domain, never on localhost.
 *
 * Locally the web app talks to gamma, so these are tested in the gamma apps instead.
 */

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** True when the page is served from this machine (the Vite dev server or a local preview). */
export function isLocalDevHost(hostname?: string): boolean {
  const host = (hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')).toLowerCase();
  return LOCAL_HOSTNAMES.has(host) || host.endsWith('.localhost');
}

export type LocalUnavailableFeature = 'apple' | 'passkey';

export interface LocalUnavailableCopy {
  /** One sentence: why the browser on localhost cannot do this. */
  readonly why: string;
  /** Where a tester can try it instead, one entry per platform. */
  readonly howToTest: readonly { platform: string; steps: string }[];
}

export const LOCAL_UNAVAILABLE_COPY: Record<LocalUnavailableFeature, LocalUnavailableCopy> = {
  apple: {
    why: 'Apple only allows Sign in with Apple on a registered https website, so it can’t run on localhost.',
    howToTest: [
      {
        platform: 'iPhone',
        steps:
          'Install OneHook Gamma (TestFlight, or the Debug build from Xcode). Sign in with your phone number, open Account settings and tap Link Apple, sign out, then tap Sign in with Apple.',
      },
      { platform: 'Android', steps: 'In OneHook Gamma, link Apple from Profile → Account. Sign out, then open more sign-in options and choose Sign in with Apple.' },
    ],
  },
  passkey: {
    why: 'OneHook passkeys belong to onehook.club, and a browser only creates or uses a passkey on the site it belongs to, so localhost can’t.',
    howToTest: [
      {
        platform: 'iPhone',
        steps:
          'In OneHook Gamma (TestFlight, or the Debug build from Xcode), sign in, open Account settings and tap Add a passkey. Sign out, then tap Use a passkey.',
      },
      { platform: 'Android', steps: 'Use the signed OneHook Gamma build. In Profile → Account, add a passkey, then sign out and use it to sign back in.' },
    ],
  },
};
