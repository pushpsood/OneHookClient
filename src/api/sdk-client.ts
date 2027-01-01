import { OneHook } from 'onehook-api-client';
import { apiBaseUrl, cognitoRegion } from '../utils/env.config';
import { rememberPhotoLink } from './photo-link';
import { RecoveryHandler } from './recovery-handler';
import { ApiError } from '../lib/api-client';
import { errorCode, errorMessage, errorStatus } from '../lib/api-errors';
import { isDeviceRevoked, isSignedOutRefusal, reportChatDeviceRevoked, reportChatSignedOut } from '../lib/chat-refusals';
import { API_OPERATIONS } from '../lib/analytics/generated/apiManifest';
import { reportIfAccountRestricted } from '../lib/account-restricted';

async function getAuthToken(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    const { fetchAuthSession } = await import('aws-amplify/auth');
    const session = await fetchAuthSession();
    return session.tokens?.idToken?.toString() || session.tokens?.accessToken?.toString() || null;
  } catch {
    return null;
  }
}

/**
 * The Smithy client parses the endpoint with `new URL(...)` at construction time, so it MUST be a
 * valid absolute URL. All services are served behind a single REST domain (`VITE_API_BASE_URL`,
 * e.g. https://api.onehook.club), so there is exactly one endpoint and no per-service routing.
 * Fall back to the current origin (or a localhost default during SSR/tests) so construction always
 * succeeds even when `apiBaseUrl` is not an absolute URL.
 */
function resolveEndpoint(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
      return window.location.origin;
    }
  }
  if (apiBaseUrl) {
    if (apiBaseUrl.startsWith('http')) return apiBaseUrl;
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin + (apiBaseUrl.startsWith('/') ? '' : '/') + apiBaseUrl;
    }
    return apiBaseUrl;
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'http://localhost:3000';
}

export const sdkClient = new OneHook({
  endpoint: resolveEndpoint(),
  requestHandler: new RecoveryHandler(),
  maxAttempts: 1,
  // The generated client's config/endpoint resolution requires a region (the model declares
  // `@sigv4`). We don't sign requests (see below), but the SDK still throws "Region is missing"
  // without one, so we pass the API's region. It is not used for auth — the Cognito JWT is.
  region: cognitoRegion || 'ap-south-1',
  // The Smithy model declares `@sigv4`, so the generated client's auth resolver would otherwise
  // demand AWS credentials and SigV4-sign every request. This browser client does NOT use IAM —
  // it authenticates to the API Gateway Cognito authorizer with a Cognito JWT (attached as a
  // Bearer token by `authMiddleware` below). We supply a no-op credentials provider purely so the
  // auth resolver doesn't throw `CredentialsProviderError`, then remove the signing middleware
  // (see below) so the SigV4 signer never runs and never clobbers the Bearer `Authorization` header.
  credentials: async () => ({ accessKeyId: 'unused', secretAccessKey: 'unused' }),
});

// Drop SigV4 request signing: authentication is the Cognito JWT Bearer token added in `authMiddleware`.
// Without this, the signer overwrites `Authorization` with a SigV4 signature and the Cognito
// authorizer rejects the request (and the resolver throws when no AWS credentials are present).
try {
  sdkClient.middlewareStack.remove('httpSigningMiddleware');
} catch {
  /* middleware name stable across the generated SDK; ignore if already absent */
}

function parseJwtSub(token: string): string | null {
  try {
    const base64Url = token.split('.')[1];
    if (!base64Url) return null;
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    const parsed = JSON.parse(jsonPayload);
    return parsed.sub || parsed['cognito:username'] || null;
  } catch {
    return null;
  }
}

sdkClient.middlewareStack.add(
  (next) => async (args) => {
    const token = await getAuthToken();
    if (token) {
      if (!(args.request as any).headers) {
        (args.request as any).headers = {};
      }
      (args.request as any).headers['Authorization'] = `Bearer ${token}`;
      const sub = parseJwtSub(token);
      if (sub) {
        (args.request as any).headers['X-User-Id'] = sub;
      }
    }
    return next(args);
  },
  { step: 'build', name: 'authMiddleware', override: true }
);

sdkClient.middlewareStack.add(
  (next) => async (args) => {
    const request = args.request as any;
    if (request?.headers) {
      delete request.headers['amz-sdk-request'];
      delete request.headers['amz-sdk-invocation-id'];
    }
    return next(args);
  },
  { step: 'finalizeRequest', name: 'stripAmzSdkHeaders', priority: 'low' }
);

// Read only the optional HTTP Link metadata. The generated SDK still owns the request,
// authentication, error handling and JSON deserialization.
sdkClient.middlewareStack.add(
  (next, context) => async (args) => {
    const result = await next(args);
    if (context.commandName === 'GenerateDownloadUrlCommand') {
      const response = result.response as { headers?: Record<string, string> };
      rememberPhotoLink(result.output, response.headers?.link);
    }
    return result;
  },
  { step: 'initialize', name: 'profilePhotoLink', override: true }
);

/** The SDK command names of every Chat REST route (`<operationId>Command`). */
const CHAT_COMMANDS = new Set(API_OPERATIONS.filter((op) => op.service === 'chat').map((op) => `${op.operationId}Command`));

/**
 * `DEVICE_REVOKED` from any Chat REST route is reported app-wide (lib/chat-refusals.ts): this device was
 * removed, so it is handled like a refused registration. RegisterDevice's own refusal is not: the
 * registering manager handles it, with its `signOut` (chat-encryption.ts). `401 SIGNED_OUT` from any
 * Chat route (this sign-in was signed out from another device) is reported too: the app signs out and
 * keeps this browser's device key.
 */
sdkClient.middlewareStack.add(
  (next, context) => async (args) => {
    try {
      return await next(args);
    } catch (err) {
      const command = (context as { commandName?: string }).commandName ?? '';
      if (CHAT_COMMANDS.has(command) && command !== 'RegisterDeviceCommand' && isDeviceRevoked(err)) {
        reportChatDeviceRevoked(err);
      }
      // Signed out from another device: every Chat route, RegisterDevice included (it keeps its keys).
      if (CHAT_COMMANDS.has(command) && isSignedOutRefusal(err)) reportChatSignedOut(err);
      throw err;
    }
  },
  { step: 'initialize', name: 'chatDeviceRevoked', override: true }
);

/**
 * `403 {code: ACCOUNT_SUSPENDED | ACCOUNT_BANNED, signOut: true, until?}` from any member route: the
 * account was suspended or banned while this browser was signed in. Reported app-wide
 * (lib/account-restricted.ts): the app signs out, keeps its message keys and shows the restricted screen
 * (hooks/use-session-ended.ts). RegisterPhone's refusal has no `signOut` and is not reported.
 */
sdkClient.middlewareStack.add(
  (next) => async (args) => {
    try {
      return await next(args);
    } catch (err) {
      reportIfAccountRestricted(err);
      throw err;
    }
  },
  { step: 'initialize', name: 'accountRestricted', override: true }
);

/**
 * Runs one SDK call and rethrows any failure as the shared {@link ApiError}, so UI code that matches
 * on `ApiError` (status, `code`, message) behaves the same whichever API it called. The SDK exception
 * is kept as `details`, so `errorGaps` and other body fields stay readable.
 */
export async function callSdk<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw toApiError(err);
  }
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const status = errorStatus(err);
  if (status === undefined) {
    // No HTTP response: a network or transport failure.
    return new ApiError(errorMessage(err, 'Network request failed'), 0, 'NETWORK_ERROR', err);
  }
  return new ApiError(
    errorMessage(err, `Request failed with status ${status}`),
    status,
    errorCode(err),
    err
  );
}

// The locked SDK omits the optional private-review fields from its field lists.
// Keep authentication, error handling and the actual requests in the generated client.
// Remove this compatibility layer once clients require the new Smithy package.
const privateReviewReads = new WeakMap<object, Promise<unknown>>();
sdkClient.middlewareStack.addRelativeTo(
  (next, context) => async args => {
    const result = await next(args);
    if (context.commandName === 'GetMyProfileCommand') {
      const response = result.response as { statusCode: number; body?: ReadableStream<Uint8Array> };
      if (response.statusCode === 200 && response.body?.tee) {
        const [normal, extension] = response.body.tee();
        response.body = normal;
        privateReviewReads.set(response, new Response(extension).json()
          .then(data => data.privateSubmissions).catch(() => undefined));
      }
    }
    return result;
  },
  { relation: 'after', toMiddleware: 'deserializerMiddleware', name: 'readOwnerCorrections' }
);
sdkClient.middlewareStack.add(
  (next, context) => async args => {
    const result = await next(args);
    if (context.commandName === 'GetMyProfileCommand') {
      const items = await privateReviewReads.get(result.response as object);
      if (Array.isArray(items)) Object.assign(result.output, { privateSubmissions: items });
    }
    return result;
  },
  { step: 'initialize', name: 'ownerCorrections' }
);
sdkClient.middlewareStack.add(
  (next, context) => async args => {
    if (context.commandName === 'UpsertMatchingProfileCommand' || context.commandName === 'UpsertChatProfileCommand') {
      const input = args.input as { discardSubmissionId?: string; editToken?: string };
      if (input.discardSubmissionId) {
        const request = args.request as { body: string };
        request.body = JSON.stringify({ editToken: input.editToken, discardSubmissionId: input.discardSubmissionId });
      }
    }
    return next(args);
  },
  { step: 'build', priority: 'high', name: 'discardOwnerCorrection' }
);
