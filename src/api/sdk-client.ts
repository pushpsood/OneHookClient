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

// onehook-api-client 2.47.0 knows both operations but drops the new optional fields.
// Keep all endpoint, auth, recovery and error handling in the generated client. Remove both
// adapters once the locked SDK passes hook-request-wire.test.ts without them.
const incomingCursors = new WeakMap<object, string>();
sdkClient.middlewareStack.add(
  (next, context) => async (args) => {
    const input = args.input as { replaceRequestId?: string; direction?: string; nextToken?: string };
    const request = args.request as { body?: string; query?: Record<string, string> };
    if (context.commandName === 'SendHookRequestCommand' && input.replaceRequestId) {
      const body = JSON.parse(request.body ?? '{}');
      if (!body.username) throw new Error('Missing hook request username');
      request.body = JSON.stringify({ ...body, replaceRequestId: input.replaceRequestId });
    }
    if (context.commandName !== 'ListHookRequestsCommand' || input.direction !== 'INCOMING') {
      return next(args);
    }
    if (input.nextToken) request.query = { ...request.query, nextToken: input.nextToken };
    const result = await next(args);
    const cursor = incomingCursors.get(result.response as object);
    if (cursor) Object.assign(result.output, { nextToken: cursor });
    return result;
  },
  { step: 'build', priority: 'high', name: 'hookRequestFields', override: true }
);

sdkClient.middlewareStack.add(
  (next, context) => async (args) => {
    const result = await next(args);
    if (context.commandName === 'ListHookRequestsCommand' &&
        (args.input as { direction?: string }).direction === 'INCOMING') {
      const response = result.response as { statusCode: number; body: BodyInit };
      if (response.statusCode === 200) {
        // Preserve the entire page for the generated deserializer. Only lift its omitted cursor.
        const bytes = new Uint8Array(await new Response(response.body).arrayBuffer());
        response.body = bytes;
        const page = JSON.parse(new TextDecoder().decode(bytes));
        if (typeof page?.nextToken === 'string') incomingCursors.set(response, page.nextToken);
      }
    }
    return result;
  },
  { step: 'deserialize', priority: 'low', name: 'incomingHookRequestCursor', override: true }
);

// Drop SigV4 request signing: authentication is the Cognito JWT Bearer token added in `authMiddleware`.
// Without this, the signer overwrites `Authorization` with a SigV4 signature and the Cognito
// authorizer rejects the request (and the resolver throws when no AWS credentials are present).
try {
  sdkClient.middlewareStack.remove('httpSigningMiddleware');
} catch {
  /* middleware name stable across the generated SDK; ignore if already absent */
}

// Pinned SDK 2.47 drops unknown Smithy fields (editToken, promotePicture) on both serialization
// and deserialization. Bridge only owner reads and saves until all builds consume that model.
const ownerTokens = new WeakMap<object, string>();
const chatTokens = new WeakMap<object, string>();
sdkClient.middlewareStack.add(
  (next, context) => async (args) => {
    const result = await next(args);
    if (!['GetMyProfileCommand', 'UpsertMatchingProfileCommand'].includes(context.commandName ?? '')) return result;
    const response = result.response as { statusCode: number; body?: ReadableStream<Uint8Array> | Uint8Array };
    if (response.statusCode === 200 && response.body) {
      const bytes = response.body instanceof Uint8Array
        ? response.body : new Uint8Array(await new Response(response.body).arrayBuffer());
      response.body = bytes;
      const data = JSON.parse(new TextDecoder().decode(bytes));
      if (typeof data.chat?.editToken === 'string') chatTokens.set(response, data.chat.editToken);
      const token = data.matching?.editToken ?? data.editToken;
      if (typeof token === 'string') ownerTokens.set(response, token);
    }
    return result;
  },
  { step: 'deserialize', name: 'captureOwnerToken', priority: 'low' }
);
sdkClient.middlewareStack.add(
  (next, context) => async (args) => {
    const save = context.commandName === 'UpsertMatchingProfileCommand';
    const extensionFields: Record<string, string[]> = {
      UpsertChatProfileCommand: ['editToken', 'clearAvatar'],
      UpsertMatchingProfileCommand: ['operationId', 'clearFields'],
      EnableMatchingCommand: ['editToken'],
      SwipeCommand: ['viewPass'],
    };
    const additions = extensionFields[context.commandName ?? ''];
    if (additions) {
      const http = args.request as { body?: string };
      const input = args.input as Record<string, unknown>;
      const patch = Object.fromEntries(additions.filter(k => input[k] !== undefined).map(k => [k, input[k]]));
      if (Object.keys(patch).length) http.body = JSON.stringify({ ...JSON.parse(http.body || '{}'), ...patch });
    }
    if (!save && context.commandName !== 'GetMyProfileCommand') return next(args);
    const request = args.request as { body?: string };
    const { editToken: token, promotePicture } = args.input as { editToken?: string; promotePicture?: string };
    if (save && (token || promotePicture) && typeof request.body === 'string') {
      request.body = JSON.stringify({
        ...JSON.parse(request.body),
        ...(token ? { editToken: token } : {}),
        ...(promotePicture ? { promotePicture } : {}),
      });
    }
    const result = await next(args);
    const output = result.output as { matching?: { editToken?: string }; editToken?: string };
    const chat = (output as { chat?: { editToken?: string } }).chat;
    const chatToken = chatTokens.get(result.response as object);
    if (chat && chatToken) chat.editToken = chatToken;
    const owner = save ? output : output.matching;
    const returned = ownerTokens.get(result.response as object);
    if (owner && returned) owner.editToken = returned;
    return result;
  },
  { step: 'build', name: 'ownerEditToken', priority: 'high' }
);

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
