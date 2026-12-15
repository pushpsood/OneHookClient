/**
 * Research consent of the signed-in member on the Identity service.
 *
 * `GET /identity/user/research-consent` answers the member's choice plus the consent text currently in
 * force; `PUT` with `{granted, version, textHash}` records a new choice and answers the same shape.
 * Granting must name the version and text hash the member was shown: when either is no longer current
 * the backend answers 409 `CONSENT_VERSION_MISMATCH`, and the UI refetches and shows the new text.
 * Withdrawing (`granted: false`) deletes the member's research data on the backend.
 * `POST /identity/user/research-consent/asked` with `{version}` records that the one-time ask was shown
 * to this account for that version (`askedVersion`; a PUT records it too). It is a no-op when already
 * recorded, and answers 409 `CONSENT_VERSION_MISMATCH` when `version` is not the current one.
 *
 * TEMPORARY: the installed `onehook-api-client` has no operations for these routes yet, so these are
 * hand-built requests to the API, authenticated exactly like the SDK (sdk-client.ts
 * `authorizationHeaders`) and listed as TEMPORARY route exceptions in
 * src/tests/api-route-contract.test.ts. That test fails as soon as the synced manifest has the
 * operations: then call them through `sdkClient` and drop the exceptions.
 */
import { apiBaseUrl } from '../utils/env.config';
import { ApiError } from '../lib/api-client';
import { bodyCode, errorMessage } from '../lib/api-errors';
import { authorizationHeaders } from './sdk-client';

export interface ResearchConsent {
  /** Whether the member currently allows research use. */
  granted: boolean;
  /** Version the member last answered, or null if never. */
  version: string | null;
  /** When the member granted (epoch ms), or null. */
  grantedAt: number | null;
  /** Consent version the one-time ask was last shown for on this account, or null if never. */
  askedVersion: string | null;
  /** Version of the consent text in force now. */
  currentVersion: string;
  /** The consent text in force now, shown to the member in full. */
  text: string;
  /** Hash of {@link text}; sent back when granting so the server knows which text was shown. */
  textHash: string;
  privacyPolicyUrl: string;
}

export interface ResearchConsentUpdate {
  granted: boolean;
  version: string;
  textHash: string;
}

/** 409 code: the version/hash sent is not the current consent text. Refetch and show the new text. */
export const CONSENT_VERSION_MISMATCH = 'CONSENT_VERSION_MISMATCH';

function parseConsent(body: unknown): ResearchConsent {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const grantedAt = typeof b.grantedAt === 'number' && Number.isFinite(b.grantedAt) ? b.grantedAt : null;
  return {
    granted: b.granted === true,
    version: typeof b.version === 'string' && b.version ? b.version : null,
    grantedAt,
    askedVersion: typeof b.askedVersion === 'string' && b.askedVersion ? b.askedVersion : null,
    currentVersion: str(b.currentVersion),
    text: str(b.text),
    textHash: str(b.textHash),
    privacyPolicyUrl: str(b.privacyPolicyUrl) || '/privacy',
  };
}

async function read(response: Promise<Response>): Promise<ResearchConsent> {
  let res: Response;
  try {
    res = await response;
  } catch (err) {
    throw new ApiError(errorMessage(err, 'Network request failed'), 0, 'NETWORK_ERROR', err);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(errorMessage(body, `Request failed with status ${res.status}`), res.status, bodyCode(body), body);
  }
  return parseConsent(body);
}

export const ResearchConsentApi = {
  /** The member's research consent and the text in force. Throws {@link ApiError}. */
  get: async (): Promise<ResearchConsent> => {
    const headers = await authorizationHeaders();
    return read(fetch(`${apiBaseUrl}/identity/user/research-consent`, { method: 'GET', headers }));
  },

  /**
   * Records a choice. Granting sends the version and hash of the text the member was shown. Throws
   * {@link ApiError}; 409 {@link CONSENT_VERSION_MISMATCH} when that text is no longer current.
   */
  put: async (update: ResearchConsentUpdate): Promise<ResearchConsent> => {
    const headers = { 'Content-Type': 'application/json', ...(await authorizationHeaders()) };
    return read(
      fetch(`${apiBaseUrl}/identity/user/research-consent`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ granted: update.granted, version: update.version, textHash: update.textHash }),
      })
    );
  },

  /**
   * Records that the one-time ask was shown for `version` (no-op if already recorded). Throws
   * {@link ApiError}; 409 {@link CONSENT_VERSION_MISMATCH} when `version` is not current.
   */
  markAsked: async (version: string): Promise<ResearchConsent> => {
    const headers = { 'Content-Type': 'application/json', ...(await authorizationHeaders()) };
    return read(
      fetch(`${apiBaseUrl}/identity/user/research-consent/asked`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ version }),
      })
    );
  },
};
