// @vitest-environment jsdom
/**
 * Research consent (api/research-consent.ts, features/research): the Settings > Privacy toggle, the
 * one-time ask after onboarding, and the privacy policy section that mirrors them.
 * `GET|PUT /identity/user/research-consent` and `POST …/asked`, authenticated like the SDK.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/common/Toast';
import { CONSENT_VERSION_MISMATCH, ResearchConsentApi } from '../api/research-consent';
import { ApiError } from '../lib/api-client';
import { uiInteractionFromTarget } from '../lib/analytics/uiTracking';
import { ResearchConsentCard } from '../features/research/ResearchConsentCard';
import { ResearchConsentAsk } from '../features/research/ResearchConsentAsk';
import {
  RESEARCH_CONSENT_COPY as COPY,
  recordResearchAsked,
  resetResearchAskSessionGuard,
} from '../features/research/research-consent';
import { Privacy, RESEARCH_ANCHOR } from '../components/legal/Privacy';

beforeAll(() => {
  if (typeof window.localStorage?.setItem !== 'function') {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i: number) => Array.from(mem.keys())[i] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  }
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
  }
});

// The SDK authenticates with the Amplify session's id token (sdk-client.ts authMiddleware).
const ID_TOKEN = `e30.${btoa(JSON.stringify({ sub: 'u1' })).replace(/=+$/, '')}.sig`;
vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: async () => ({ tokens: { idToken: { toString: () => ID_TOKEN } } }),
}));

/** Every request, as `(url, init)` with lower-case header names: the SDK sends a `Request`. */
const fetchMock = vi.fn();
async function sdkFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(String(input), init);
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
  const headers = Object.fromEntries(req.headers.entries());
  return fetchMock(req.url, { method: req.method, headers, ...(body ? { body } : {}) });
}

const V1 = {
  granted: false,
  version: null,
  grantedAt: null,
  askedVersion: null,
  currentVersion: 'v1',
  text: 'We use your profile answers and app activity under a pseudonymous id to improve OneHook.',
  textHash: 'hash-v1',
  privacyPolicyUrl: 'https://onehook.club/privacy#research',
};
const V1_GRANTED = { ...V1, granted: true, version: 'v1', grantedAt: Date.UTC(2026, 11, 20) };
const V2 = { ...V1, currentVersion: 'v2', text: 'Updated research text, version two.', textHash: 'hash-v2' };

const respond = (status: number, body: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** Queued answers for GET/PUT, in order. */
let answers: Response[] = [];
/** Queued answers for POST …/asked, in order; when empty it answers 200 with the version recorded. */
let askedAnswers: Response[] = [];

/** The SDK retries a 5xx itself (standard retry strategy, 3 attempts), so a failure answers each attempt. */
const SDK_ATTEMPTS = 3;
const attemptsFor = (status: number) => (status >= 500 ? SDK_ATTEMPTS : 1);

function answer(status: number, body: unknown) {
  for (let i = 0; i < attemptsFor(status); i++) answers.push(respond(status, body));
}
function answerAsked(status: number, body: unknown) {
  for (let i = 0; i < attemptsFor(status); i++) askedAnswers.push(respond(status, body));
}

function routeFetch(url: unknown, init?: RequestInit): Promise<Response> {
  if (String(url).endsWith('/research-consent/asked')) {
    const next = askedAnswers.shift();
    if (next) return Promise.resolve(next);
    const { version } = JSON.parse(String(init?.body ?? '{}')) as { version?: string };
    return Promise.resolve(respond(200, { ...V1, currentVersion: version, askedVersion: version }));
  }
  const next = answers.shift();
  return next ? Promise.resolve(next) : Promise.reject(new TypeError('no answer queued'));
}

const calls = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: init?.method as string,
    body: init?.body ? JSON.parse(init.body as string) : undefined,
  }));
const puts = () => calls().filter((c) => c.method === 'PUT');
const gets = () => calls().filter((c) => c.method === 'GET');
const askedPosts = () => calls().filter((c) => c.method === 'POST');

beforeEach(() => {
  vi.clearAllMocks();
  answers = [];
  askedAnswers = [];
  fetchMock.mockImplementation(routeFetch);
  resetResearchAskSessionGuard();
  window.localStorage.clear();
  vi.stubGlobal('fetch', sdkFetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ResearchConsentApi', () => {
  it('GETs /identity/user/research-consent through the SDK, with its auth headers', async () => {
    answer(200, V1_GRANTED);
    await expect(ResearchConsentApi.get()).resolves.toEqual(V1_GRANTED);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/identity\/user\/research-consent$/);
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ authorization: `Bearer ${ID_TOKEN}`, 'x-user-id': 'u1' });
  });

  it('PUTs {granted, version, textHash} and reads the same shape back', async () => {
    answer(200, V1_GRANTED);
    await expect(ResearchConsentApi.put({ granted: true, version: 'v1', textHash: 'hash-v1' })).resolves.toEqual(V1_GRANTED);
    expect(calls()[0]).toMatchObject({ method: 'PUT', body: { granted: true, version: 'v1', textHash: 'hash-v1' } });
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'content-type': 'application/json', authorization: `Bearer ${ID_TOKEN}` });
  });

  it('reads defensively: off and null when fields are missing', async () => {
    answer(200, { currentVersion: 'v1', text: 't', textHash: 'h' });
    await expect(ResearchConsentApi.get()).resolves.toMatchObject({ granted: false, version: null, grantedAt: null, askedVersion: null });
  });

  it('POSTs {version} to …/asked and reads the same shape back (askedVersion)', async () => {
    answerAsked(200, { ...V1, askedVersion: 'v1' });
    await expect(ResearchConsentApi.markAsked('v1')).resolves.toEqual({ ...V1, askedVersion: 'v1' });
    expect(calls()[0]).toMatchObject({ method: 'POST', body: { version: 'v1' } });
    expect(calls()[0].url).toMatch(/\/identity\/user\/research-consent\/asked$/);
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'content-type': 'application/json', authorization: `Bearer ${ID_TOKEN}` });
  });

  it('throws ApiError with status and code (409 CONSENT_VERSION_MISMATCH)', async () => {
    answer(409, { code: CONSENT_VERSION_MISMATCH });
    const err = await ResearchConsentApi.put({ granted: true, version: 'v0', textHash: 'x' }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: CONSENT_VERSION_MISMATCH });
  });
});

describe('Settings > Privacy: ResearchConsentCard', () => {
  const renderCard = () =>
    render(
      <ToastProvider>
        <ResearchConsentCard />
      </ToastProvider>
    );
  const toggle = () => screen.getByRole('switch', { name: COPY.toggle });

  it('off by default: shows the server text in full, the privacy link and the state', async () => {
    answer(200, V1);
    renderCard();
    expect((await screen.findByRole('switch', { name: COPY.toggle })).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('research-consent-text').textContent).toBe(V1.text);
    expect(screen.getByTestId('research-consent-status').textContent).toBe('Off');
    const link = screen.getByRole('link', { name: COPY.privacyLink });
    expect(link.getAttribute('href')).toBe(V1.privacyPolicyUrl);
    expect(puts()).toEqual([]);
  });

  it('shows a three-line preview that Read more expands in place and Read less collapses', async () => {
    answer(200, V1);
    renderCard();
    await screen.findByRole('switch', { name: COPY.toggle });
    const text = screen.getByTestId('research-consent-text');
    // The whole text is in the page; collapsed, it is clamped to three lines (no inner scroll box).
    expect(text.textContent).toBe(V1.text);
    expect(text.className).toContain('line-clamp-3');
    expect(text.className).not.toMatch(/overflow-y-auto|max-h-/);
    const more = screen.getByRole('button', { name: COPY.readMore });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.getAttribute('aria-controls')).toBe(text.id);
    expect(uiInteractionFromTarget(more)).toEqual({ elementId: 'settings.research_consent_text_expand', action: 'tap', value: 'expand' });

    const policy = screen.getByRole('link', { name: COPY.privacyLink });
    expect(more.nextElementSibling).toBe(policy);
    fireEvent.click(more);
    expect(text.className).not.toContain('line-clamp-3');
    const less = screen.getByRole('button', { name: COPY.readLess });
    expect(less.nextElementSibling).toBe(policy);
    expect(less.getAttribute('aria-expanded')).toBe('true');
    expect(uiInteractionFromTarget(less)).toEqual({ elementId: 'settings.research_consent_text_expand', action: 'tap', value: 'collapse' });

    fireEvent.click(less);
    expect(text.className).toContain('line-clamp-3');
    expect(screen.getByRole('button', { name: COPY.readMore })).toBeTruthy();
    // Expanding is reading, not consenting.
    expect(puts()).toEqual([]);
  });

  it('the toggle, link and dialog carry the catalog ids', async () => {
    answer(200, V1_GRANTED);
    renderCard();
    await screen.findByRole('switch', { name: COPY.toggle });
    expect(uiInteractionFromTarget(toggle())).toMatchObject({ elementId: 'settings.research_consent_toggle', action: 'toggle', value: 'off' });
    expect(uiInteractionFromTarget(screen.getByRole('link', { name: COPY.privacyLink }))).toMatchObject({
      elementId: 'settings.research_privacy_link',
    });
    fireEvent.click(toggle());
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: COPY.confirmSubmit }))).toMatchObject({
      elementId: 'settings.research_consent_confirm',
      action: 'submit',
    });
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: COPY.confirmCancel }))).toMatchObject({
      elementId: 'settings.research_consent_confirm',
      action: 'dismiss',
    });
  });

  it('turning on sends the current version and hash, then shows On since …', async () => {
    answer(200, V1);
    answer(200, V1_GRANTED);
    renderCard();
    await screen.findByRole('switch', { name: COPY.toggle });
    await act(async () => fireEvent.click(toggle()));
    expect(puts()).toEqual([expect.objectContaining({ body: { granted: true, version: 'v1', textHash: 'hash-v1' } })]);
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByTestId('research-consent-status').textContent).toMatch(/^On since /);
    expect(await screen.findByText(COPY.turnedOn)).toBeTruthy();
  });

  it('turning off asks first with the deletion warning; Cancel sends nothing', async () => {
    answer(200, V1_GRANTED);
    renderCard();
    await screen.findByRole('switch', { name: COPY.toggle });
    fireEvent.click(toggle());
    expect(screen.getByRole('heading', { name: 'Turn off research sharing?' })).toBeTruthy();
    expect(screen.getByText('Your research data will be deleted.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: COPY.confirmCancel }));
    expect(puts()).toEqual([]);
    expect(toggle().getAttribute('aria-checked')).toBe('true');
  });

  it('confirming sends granted:false', async () => {
    answer(200, V1_GRANTED);
    answer(200, { ...V1, version: 'v1' });
    renderCard();
    await screen.findByRole('switch', { name: COPY.toggle });
    fireEvent.click(toggle());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: COPY.confirmSubmit })));
    expect(puts()).toEqual([expect.objectContaining({ body: { granted: false, version: 'v1', textHash: 'hash-v1' } })]);
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'));
    expect(await screen.findByText(COPY.turnedOff)).toBeTruthy();
  });

  it('409 CONSENT_VERSION_MISMATCH on grant: refetches, shows the new text, stays off, does not retry', async () => {
    answer(200, V1);
    answer(409, { code: CONSENT_VERSION_MISMATCH });
    answer(200, V2);
    renderCard();
    await screen.findByRole('switch', { name: COPY.toggle });
    await act(async () => fireEvent.click(toggle()));
    await waitFor(() => expect(screen.getByTestId('research-consent-text').textContent).toBe(V2.text));
    expect(screen.getByText(COPY.textChanged)).toBeTruthy();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(calls().map((c) => c.method)).toEqual(['GET', 'PUT', 'GET']);
    // Agreeing again now sends the new version.
    answer(200, { ...V2, granted: true, version: 'v2', grantedAt: 1 });
    await act(async () => fireEvent.click(toggle()));
    expect(puts()[1].body).toEqual({ granted: true, version: 'v2', textHash: 'hash-v2' });
  });

  it('409 on withdraw: refetches and withdraws against the new version (turning off never gets stuck)', async () => {
    answer(200, V1_GRANTED);
    answer(409, { code: CONSENT_VERSION_MISMATCH });
    answer(200, { ...V2, granted: true, version: 'v1' });
    answer(200, { ...V2, version: 'v2' });
    renderCard();
    await screen.findByRole('switch', { name: COPY.toggle });
    fireEvent.click(toggle());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: COPY.confirmSubmit })));
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'));
    expect(puts().map((p) => p.body)).toEqual([
      { granted: false, version: 'v1', textHash: 'hash-v1' },
      { granted: false, version: 'v2', textHash: 'hash-v2' },
    ]);
  });

  it('a failed save shows the server message (errorMessage), else the fallback; the toggle stays put', async () => {
    answer(200, V1);
    answer(500, { error: 'Something went wrong on our side.', code: 'INTERNAL' });
    renderCard();
    await screen.findByRole('switch', { name: COPY.toggle });
    await act(async () => fireEvent.click(toggle()));
    expect(await screen.findByText('Something went wrong on our side.')).toBeTruthy();
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    answer(503, {});
    await act(async () => fireEvent.click(toggle()));
    expect(await screen.findByText('Request failed with status 503')).toBeTruthy();
  });

  it('a failed load shows the error and no toggle', async () => {
    answer(500, { error: 'Identity is unavailable.', code: 'INTERNAL' });
    renderCard();
    expect(await screen.findByText('Identity is unavailable.')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

describe('the one-time research ask after onboarding', () => {
  const renderAsk = (userId = 'u1') =>
    render(
      <ToastProvider>
        <button type="button" data-track-exempt="disabled: test fixture">
          App behind
        </button>
        <ResearchConsentAsk userId={userId} />
      </ToastProvider>
    );
  const ask = () => screen.queryByTestId('research-consent-ask');

  it('is shown when not agreed, non-modal, with the full text and nothing pre-selected', async () => {
    answer(200, V1);
    renderAsk();
    const panel = await screen.findByTestId('research-consent-ask');
    expect(panel.getAttribute('aria-modal')).toBe('false');
    // The full text, with no Read more and no inner scroll box: the panel itself scrolls.
    const text = screen.getByTestId('research-ask-text');
    expect(text.textContent).toBe(V1.text);
    expect(text.className).not.toMatch(/line-clamp|overflow-y-auto|max-h-/);
    expect(screen.queryByRole('button', { name: COPY.readMore })).toBeNull();
    expect(panel.className).toContain('overflow-y-auto');
    expect(panel.querySelectorAll('input:checked, [aria-checked="true"]')).toHaveLength(0);
    expect(screen.getByRole('link', { name: COPY.privacyLink }).getAttribute('href')).toBe(V1.privacyPolicyUrl);
    // Never blocks: the app behind stays usable.
    const behind = screen.getByRole('button', { name: 'App behind' });
    const onClick = vi.fn();
    behind.addEventListener('click', onClick);
    fireEvent.click(behind);
    expect(onClick).toHaveBeenCalled();
    expect(puts()).toEqual([]);
  });

  it('carries the catalog ids', async () => {
    answer(200, V1);
    renderAsk();
    await screen.findByTestId('research-consent-ask');
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: COPY.askAgree }))).toEqual({
      elementId: 'onboarding.research_consent_ask',
      action: 'submit',
      value: 'agree',
    });
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: COPY.askNotNow }))).toEqual({
      elementId: 'onboarding.research_consent_ask',
      action: 'submit',
      value: 'not_now',
    });
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: COPY.askClose }))).toEqual({
      elementId: 'onboarding.research_consent_ask',
      action: 'dismiss',
    });
  });

  it('"Not now" closes it and changes nothing', async () => {
    answer(200, V1);
    renderAsk();
    await screen.findByTestId('research-consent-ask');
    fireEvent.click(screen.getByRole('button', { name: COPY.askNotNow }));
    expect(ask()).toBeNull();
    expect(puts()).toEqual([]);
  });

  it('Close (X) is "Not now" too', async () => {
    answer(200, V1);
    renderAsk();
    await screen.findByTestId('research-consent-ask');
    fireEvent.click(screen.getByRole('button', { name: COPY.askClose }));
    expect(ask()).toBeNull();
    expect(puts()).toEqual([]);
  });

  it('is shown when the account was never asked (askedVersion null) or asked for an older version', async () => {
    answer(200, V1);
    const a = renderAsk('u1');
    expect(await screen.findByTestId('research-consent-ask')).toBeTruthy();
    a.unmount();

    answer(200, { ...V2, askedVersion: 'v1' });
    renderAsk('u2');
    expect(await screen.findByTestId('research-consent-ask')).toBeTruthy();
    expect(screen.getByTestId('research-ask-text').textContent).toBe(V2.text);
  });

  it('is not shown when the account was already asked for the current version, nor when agreed to it', async () => {
    answer(200, { ...V1, askedVersion: 'v1' });
    const a = renderAsk('u1');
    await waitFor(() => expect(gets()).toHaveLength(1));
    await act(async () => {});
    expect(ask()).toBeNull();
    a.unmount();

    // Agreed to the current version, even if never asked (Settings).
    answer(200, V1_GRANTED);
    renderAsk('u2');
    await waitFor(() => expect(gets()).toHaveLength(2));
    await act(async () => {});
    expect(ask()).toBeNull();
    expect(askedPosts()).toEqual([]);
  });

  it('is shown again when agreed to an older version and not yet asked for the current one', async () => {
    answer(200, { ...V2, granted: true, version: 'v1', grantedAt: 1, askedVersion: 'v1' });
    renderAsk();
    expect(await screen.findByTestId('research-consent-ask')).toBeTruthy();
  });

  it('records the ask on the account once, with the current version, and does not use localStorage', async () => {
    answer(200, V1);
    renderAsk();
    await screen.findByTestId('research-consent-ask');
    await waitFor(() => expect(askedPosts()).toHaveLength(1));
    expect(askedPosts()[0]).toMatchObject({ method: 'POST', body: { version: 'v1' } });
    expect(askedPosts()[0].url).toMatch(/\/identity\/user\/research-consent\/asked$/);
    expect(fetchMock.mock.calls.find(([u]) => String(u).endsWith('/asked'))?.[1].headers).toMatchObject({
      'content-type': 'application/json',
      authorization: `Bearer ${ID_TOKEN}`,
    });
    fireEvent.click(screen.getByRole('button', { name: COPY.askNotNow }));
    await act(async () => {});
    expect(askedPosts()).toHaveLength(1);
    expect(window.localStorage.length).toBe(0);
  });

  it('never blocks on recording: shown while the POST is pending, and not re-shown in the session if it is slow', async () => {
    let finish: (r: Response) => void = () => {};
    fetchMock.mockImplementation((url: unknown, init?: RequestInit) =>
      String(url).endsWith('/asked') ? new Promise<Response>((resolve) => (finish = resolve)) : routeFetch(url, init)
    );
    answer(200, V1);
    const first = renderAsk();
    await screen.findByTestId('research-consent-ask');
    await waitFor(() => expect(askedPosts()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: COPY.askNotNow }));
    first.unmount();

    // Same session, POST still in flight: the server still says askedVersion null.
    answer(200, V1);
    renderAsk();
    await waitFor(() => expect(gets()).toHaveLength(2));
    await act(async () => {});
    expect(ask()).toBeNull();
    expect(askedPosts()).toHaveLength(1);
    finish(respond(200, { ...V1, askedVersion: 'v1' }));
  });

  it('409 on recording: refetches and does not show the ask again', async () => {
    let finish: (r: Response) => void = () => {};
    fetchMock.mockImplementation((url: unknown, init?: RequestInit) =>
      String(url).endsWith('/asked') ? new Promise<Response>((resolve) => (finish = resolve)) : routeFetch(url, init)
    );
    answer(200, V1);
    answer(200, V2);
    renderAsk();
    await screen.findByTestId('research-consent-ask');
    await waitFor(() => expect(askedPosts()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: COPY.askNotNow }));
    await act(async () => finish(respond(409, { code: CONSENT_VERSION_MISMATCH })));
    await waitFor(() => expect(gets()).toHaveLength(2));
    await act(async () => {});
    expect(ask()).toBeNull();
    // Closed before the new text arrived: v2 was not shown, so it is not recorded.
    expect(askedPosts().map((p) => p.body)).toEqual([{ version: 'v1' }]);
  });

  it('409 on recording while open: shows the refetched text and records that version once', async () => {
    answer(200, V1);
    answerAsked(409, { code: CONSENT_VERSION_MISMATCH });
    answer(200, V2);
    renderAsk();
    await screen.findByTestId('research-consent-ask');
    await waitFor(() => expect(screen.getByTestId('research-ask-text').textContent).toBe(V2.text));
    await waitFor(() => expect(askedPosts()).toHaveLength(2));
    await act(async () => {});
    expect(askedPosts().map((p) => p.body)).toEqual([{ version: 'v1' }, { version: 'v2' }]);
    expect(gets()).toHaveLength(2);
  });

  it('"I agree" sends the shown version and hash and closes', async () => {
    answer(200, V1);
    answer(200, V1_GRANTED);
    renderAsk();
    await screen.findByTestId('research-consent-ask');
    await waitFor(() => expect(askedPosts()).toHaveLength(1));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: COPY.askAgree })));
    expect(puts()).toEqual([expect.objectContaining({ body: { granted: true, version: 'v1', textHash: 'hash-v1' } })]);
    await waitFor(() => expect(ask()).toBeNull());
  });

  it('409 on agree: shows the new text, records it as asked, and keeps asking; an error shows the server message', async () => {
    answer(200, V1);
    answer(409, { code: CONSENT_VERSION_MISMATCH });
    answer(200, V2);
    renderAsk();
    await screen.findByTestId('research-consent-ask');
    await waitFor(() => expect(askedPosts()).toHaveLength(1));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: COPY.askAgree })));
    await waitFor(() => expect(screen.getByTestId('research-ask-text').textContent).toBe(V2.text));
    expect(screen.getByText(COPY.textChanged)).toBeTruthy();
    await waitFor(() => expect(askedPosts().map((p) => p.body)).toEqual([{ version: 'v1' }, { version: 'v2' }]));

    answer(500, { error: 'Try again in a moment.', code: 'INTERNAL' });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: COPY.askAgree })));
    expect(await screen.findByText('Try again in a moment.')).toBeTruthy();
    expect(ask()).not.toBeNull();
  });
});

describe('recordResearchAsked (fire and forget)', () => {
  it('retries once on a failure, then gives up without throwing', async () => {
    answerAsked(503, {});
    answerAsked(200, { ...V1, askedVersion: 'v1' });
    await expect(recordResearchAsked('v1', { retryDelayMs: 0 })).resolves.toBe('recorded');
    // The first call's SDK attempts all fail, then the app's one retry succeeds on its first attempt.
    expect(askedPosts().map((p) => p.body)).toEqual(Array(SDK_ATTEMPTS + 1).fill({ version: 'v1' }));

    fetchMock.mockClear();
    answerAsked(500, {});
    answerAsked(500, {});
    await expect(recordResearchAsked('v1', { retryDelayMs: 0 })).resolves.toBe('failed');
    expect(askedPosts()).toHaveLength(2 * SDK_ATTEMPTS);
  });

  it('does not retry a 409 CONSENT_VERSION_MISMATCH', async () => {
    answerAsked(409, { code: CONSENT_VERSION_MISMATCH });
    await expect(recordResearchAsked('v0', { retryDelayMs: 0 })).resolves.toBe('version_mismatch');
    expect(askedPosts()).toHaveLength(1);
  });
});

describe('privacy policy: research and model training', () => {
  it('has the section, mirroring the consent', () => {
    // Static render: the page's layout effects (Seo, header ResizeObserver) are not under test here.
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/privacy']}>
        <Privacy />
      </MemoryRouter>
    );
    const heading = within(container).getByRole('heading', { name: /Research and Model Training/ });
    const section = heading.parentElement as HTMLElement;
    expect(section.id).toBe(RESEARCH_ANCHOR);
    const text = section.textContent ?? '';
    for (const phrase of [
      'pseudonymous ID',
      'profile answers',
      'activity in the app',
      'never include your phone number, email address, social media handles',
      'device identifiers',
      'Help improve OneHook',
      'turn it off at any time',
      'we delete your research data',
      'can then no longer be linked to you and may be kept for research',
      'separate, encrypted store',
      'restricted',
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it('is marked for counsel review in code', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/legal/Privacy.tsx'), 'utf8');
    const at = src.indexOf('Requires counsel review before prod');
    expect(at).toBeGreaterThan(-1);
    expect(src.indexOf('10. Research and Model Training')).toBeGreaterThan(at);
  });
});
