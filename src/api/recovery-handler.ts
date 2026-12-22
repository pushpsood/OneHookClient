import { FetchHttpHandler } from '@smithy/fetch-http-handler';
import { recover } from '../lib/request-recovery';

export class RecoveryHandler extends FetchHttpHandler {
  override handle(...args: Parameters<FetchHttpHandler['handle']>) {
    if (!['GET', 'HEAD'].includes(args[0].method)) return super.handle(...args);
    return recover(() => super.handle(...args), ({ response }) => ({
      status: response.statusCode,
      after: response.headers?.['retry-after'],
      discard: () => { void response.body?.cancel?.().catch(() => {}); },
    }), args[1]?.abortSignal as AbortSignal | undefined);
  }
}
