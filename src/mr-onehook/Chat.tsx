import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  Heart,
  LockKeyhole,
  MessageCircle,
  Sparkles,
  X,
} from 'lucide-react';
import type { PublicChatMessage } from 'onehook-mr-onehook-client';
import { ModalDialog } from '../components/common/ModalDialog';
import { UiElement } from '../lib/analytics/generated/telemetryCatalog';
import { trackProps } from '../lib/analytics/uiTracking';

const starters = [
  { Icon: Heart, text: 'What is OneHook?' },
  { Icon: MessageCircle, text: 'How do I match?' },
  { Icon: LockKeyhole, text: 'Are chats private?' },
];

function Composer({
  onSend,
  busy = false,
  followUp = false,
}: {
  onSend: (question: string) => void;
  busy?: boolean;
  followUp?: boolean;
}) {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !text.trim()) {
          input.current?.focus();
          return;
        }
        onSend(text.trim());
        setText('');
        if (followUp) input.current?.focus();
      }}
    >
      <Sparkles className="sparkles" size={22} aria-hidden />
      <input
        ref={input}
        type="text"
        autoComplete="off"
        value={text}
        maxLength={800}
        onChange={(event) => setText(event.target.value)}
        placeholder={followUp ? 'Ask a follow-up…' : 'Ask me about OneHook…'}
        aria-label={followUp ? 'Ask a follow-up' : 'Ask me about OneHook'}
      />
      <button
        className="send"
        type="submit"
        aria-label="Send question"
        disabled={busy}
        {...trackProps(UiElement.LANDING_CHATBOT_WIDGET, { value: 'send' })}
      >
        <ArrowUp size={23} strokeWidth={2.35} aria-hidden />
      </button>
    </form>
  );
}

export function Chat() {
  const [messages, setMessages] = useState<PublicChatMessage[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const history = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const log = history.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [messages, error]);

  useEffect(() => () => request.current?.abort(), []);

  function close() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setMessages([]);
    setError('');
    opener.current?.focus({ preventScroll: true });
  }

  async function send(text: string) {
    if (request.current) return;
    if (!messages.length) opener.current = document.activeElement as HTMLElement;
    const controller = new AbortController();
    request.current = controller;
    // A failed question has no reply. Replace it on edit or retry.
    const prior = error ? messages.slice(0, -1) : messages;
    const next: PublicChatMessage[] = [...prior, { role: 'user', content: text }];
    setMessages(next);
    setBusy(true);
    setError('');
    try {
      const { ask } = await import('./publicChat');
      if (controller.signal.aborted) return;
      const content = await ask(next, controller.signal);
      if (!controller.signal.aborted) setMessages([...next, { role: 'assistant', content }]);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const status = (cause as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      setError(
        status === 429
          ? 'I’ve had a lot of questions. Try again in a minute.'
          : 'I couldn’t answer that just now. Try again or ask another question.'
      );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div className="ask">
      <Composer onSend={send} />
      <div className="starters">
        {starters.map(({ Icon, text }, index) => (
          <button
            type="button"
            key={text}
            onClick={() => send(text)}
            {...trackProps(UiElement.LANDING_CHATBOT_WIDGET, { value: 'start', index })}
          >
            <Icon aria-hidden size={16} />
            {text}
          </button>
        ))}
      </div>
      <ModalDialog
        open={messages.length > 0}
        onClose={close}
        label="Chat with Mr.OneHook"
        className="chat"
      >
        <div className="dialog-bar">
          <img src="/hello.webp" alt="" width="44" height="44" />
          <div>
            Mr.OneHook
            <small>This chat is for OneHook questions only.</small>
          </div>
          <button
            type="button"
            className="close"
            aria-label="Close and clear chat"
            onClick={close}
            {...trackProps(UiElement.LANDING_CHATBOT_WIDGET, { value: 'close' })}
          >
            <X size={20} />
          </button>
        </div>
        <a
          className="companion-link"
          href="https://onehook.club/redeem"
          {...trackProps(UiElement.LANDING_GET_STARTED)}
        >
          <span>
            <strong>Sign in to OneHook</strong> for a dating companion and guidance on complex
            relationships.
          </span>
          <ArrowUpRight size={18} aria-hidden />
        </a>
        <div role="log" aria-label="Conversation" className="messages" ref={history}>
          {messages.map(({ role, content }, index) => (
            <p className={role} key={index}>
              <span className="sr-only">{role === 'user' ? 'You' : 'Mr.OneHook'}. </span>
              {content}
            </p>
          ))}
          {busy && (
            <p className="assistant pending">
              Thinking<span>…</span>
            </p>
          )}
          {error && (
            <p className="assistant">
              {error}{' '}
              <button
                className="retry"
                type="button"
                onClick={() => send(messages.at(-1)!.content!)}
                {...trackProps(UiElement.LANDING_NOTICE_RETRY)}
              >
                Retry
              </button>
            </p>
          )}
        </div>
        <Composer onSend={send} busy={busy} followUp />
        <small>Leave out personal details. Closing clears this chat.</small>
      </ModalDialog>
    </div>
  );
}
