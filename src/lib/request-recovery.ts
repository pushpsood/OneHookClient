/** One budget for an explicitly replayable operation, including any signed-link renewal. */
export const MAX_RETRIES = 2;

export function retryDelay(attempt: number, status: number, after?: string | null) {
  if (attempt >= MAX_RETRIES || ![408, 429, 500, 502, 503, 504].includes(status)) return null;
  const delay = (attempt === 0 ? 300 : 900) + Math.random() * 150;
  if (after == null) return delay;
  const wait = /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
  return Number.isFinite(wait) && wait <= 5000 ? Math.max(delay, wait) : null;
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const cancel = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

export class TransferFailure extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter?: string | null) { super(message); }
}

type Result = { status: number; after?: string | null; discard?: () => void };
function networkFailure(error: unknown): Result {
  if (error instanceof TransferFailure) return { status: error.status, after: error.retryAfter };
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'NetworkError' ||
      // error-message-guard: identify browser transport failures only, never display this message
      (error.name === 'TypeError' && /failed to fetch|fetch failed|load failed|networkerror/i.test(error.message)))) {
    return { status: 408 };
  }
  throw error;
}

export async function recover<T>(
  operation: () => Promise<T>,
  inspect: (result: T) => Result = () => ({ status: 200 }),
  signal?: AbortSignal,
  renew?: () => Promise<boolean>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    let outcome: { value: T } | { error: unknown };
    let result: Result;
    try {
      const value = await operation();
      outcome = { value };
      result = inspect(value);
    } catch (error) {
      outcome = { error };
      result = networkFailure(error);
    }
    if (renew && attempt < MAX_RETRIES && [401, 403].includes(result.status) && await renew()) {
      renew = undefined;
      result.discard?.();
      continue;
    }
    const delay = retryDelay(attempt, result.status, result.after);
    if (delay == null) {
      if ('error' in outcome) throw outcome.error;
      return outcome.value;
    }
    result.discard?.();
    await sleep(delay, signal);
    for (let n = 0; n < 12 && globalThis.navigator?.onLine === false; n++) await sleep(250, signal);
    if (globalThis.navigator?.onLine === false) throw new Error('Offline');
  }
}

export function transfer(operation: () => Promise<Response>, signal?: AbortSignal, renew?: () => Promise<boolean>) {
  return recover(operation, response => ({
    status: response.status,
    after: response.headers?.get?.('Retry-After'),
    discard: () => { void response.body?.cancel?.().catch(() => {}); },
  }), signal, renew);
}

export function graphRequest<T>(query: string, send: () => Promise<T>) {
  return /^\s*query\b/.test(query) ? recover(send) : send();
}
