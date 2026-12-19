import {
  MrOneHookServiceClient,
  PublicProductChatCommand,
  type PublicChatMessage,
} from 'onehook-mr-onehook-client';

// CloudFront forwards only this anonymous command. No account or match context.
const introChatClient = new MrOneHookServiceClient({
  endpoint: window.location.origin,
  maxAttempts: 1,
  requestHandler: { requestTimeout: 30000, credentials: 'omit' },
});

export async function ask(messages: PublicChatMessage[], signal: AbortSignal) {
  const result = await introChatClient.send(new PublicProductChatCommand({ messages: messages.slice(-9) }), {
    abortSignal: signal,
  });
  if (!result.reply?.trim()) throw new Error('Empty answer');
  return result.reply;
}
