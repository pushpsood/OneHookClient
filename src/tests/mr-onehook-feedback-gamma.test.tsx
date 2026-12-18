// @vitest-environment jsdom
import React from 'react';
import { Blob as FetchBlob } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MrOneHookFeedback } from '../features/chat/MrOneHookFeedback';
import { mrOneHookClient, submitChatFeedback } from '../api/external-sdk-clients';
import {
  parseMemberChatResponse,
  parseSessionDetail,
  RatingLocked,
} from '../lib/mr-onehook-contract';

// Use only the same disposable gamma fixture as the native clients. Never print the token or response.
const file = process.env.ONEHOOK_GAMMA_FEEDBACK_FILE;
vi.mock('../utils/env.config', () => ({
  chatbotUrl: 'https://chatbot.gamma.onehook.club',
  portalModerationBaseUrl: '',
}));
vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: async () => {
    if (!file) throw new Error('Missing gamma fixture');
    const fixture = JSON.parse(readFileSync(file, 'utf8'));
    if (fixture.feedbackOnly !== true || !fixture.token) throw new Error('Invalid gamma fixture');
    return { tokens: { idToken: fixture.token } };
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it.skipIf(!file)(
  'restores the same Weekly check-in and locked vote on gamma, then submits one explanation',
  async () => {
    // Smithy uses Blob.arrayBuffer with the native fetch stream. jsdom lacks that method.
    vi.stubGlobal('Blob', FetchBlob);
    const reply = parseMemberChatResponse(
      await mrOneHookClient.productConnectionChat({
        message: 'Weekly check-in',
        sessionOptions: { persist: true },
        idempotencyKey: randomUUID(),
      })
    );
    const sessionId = reply.session?.sessionId;
    if (!sessionId) throw new Error('Missing saved session');
    try {
      if (!reply.feedbackToken) throw new Error('Missing receipt');
      render(<MrOneHookFeedback token={reply.feedbackToken} />);
      fireEvent.click(screen.getByRole('button', { name: 'Helpful' }));
      await screen.findByText('Add details', {}, { timeout: 10000 });
      cleanup();

      async function readLast() {
        const session = parseSessionDetail(
          await mrOneHookClient.getChatSession({ sessionId: sessionId! })
        );
        const message = session?.messages.at(-1);
        if (!message?.feedbackToken || message.content !== reply.reply)
          throw new Error('Saved reply did not restore');
        return { token: message.feedbackToken, rating: message.rating };
      }
      const saved = await readLast();
      expect(saved.rating?.helpful).toBe(true);
      expect(saved.rating?.hasDetail).toBe(false);
      render(<MrOneHookFeedback {...saved} />);
      expect(screen.getByRole('button', { name: 'Helpful' }).hasAttribute('disabled')).toBe(true);
      expect(screen.queryByRole('button', { name: 'Not helpful' })).toBeNull();
      fireEvent.click(screen.getByText('Add details'));
      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: 'Synthetic web check. The one question helped.' },
      });
      fireEvent.click(screen.getByText('Send details'));
      await screen.findByText('Details sent', {}, { timeout: 10000 });
      expect((await readLast()).rating).toEqual({ helpful: true, hasDetail: true });
      await expect(submitChatFeedback(saved.token, false)).rejects.toBeInstanceOf(RatingLocked);
      await expect(submitChatFeedback(saved.token, true, 'Another note')).rejects.toBeInstanceOf(
        RatingLocked
      );
    } finally {
      cleanup();
      await mrOneHookClient.deleteChatSession({ sessionId });
    }
  },
  60000
);
