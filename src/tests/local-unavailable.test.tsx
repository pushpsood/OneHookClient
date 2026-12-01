// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { ToastProvider } from '../components/common/Toast';
import { Login } from '../components/auth/Login';
import { LocalUnavailableButton } from '../components/common/LocalUnavailableButton';
import { isLocalDevHost, LOCAL_UNAVAILABLE_COPY } from '../lib/local-dev';

// Login reads isLocalDevHost(); the real function is kept for the unit test via `actual`.
const host = vi.hoisted(() => ({ local: true }));
vi.mock('../lib/local-dev', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/local-dev')>();
  return {
    ...actual,
    isLocalDevHost: (hostname?: string) => (hostname === undefined ? host.local : actual.isLocalDevHost(hostname)),
  };
});

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof globalThis.CSS === 'undefined') {
    (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = { escape: (s: string) => s };
  } else if (typeof globalThis.CSS.escape !== 'function') {
    globalThis.CSS.escape = (s: string) => s;
  }
});

const wrap = (node: ReactNode) => (
  <MemoryRouter>
    <ToastProvider>{node}</ToastProvider>
  </MemoryRouter>
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('isLocalDevHost', () => {
  it('treats only this machine as local', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', '[::1]', 'app.localhost', 'LOCALHOST']) {
      expect(isLocalDevHost(host), host).toBe(true);
    }
    for (const host of ['onehook.club', 'www.onehook.club', 'localhost.example.com', '10.0.0.5']) {
      expect(isLocalDevHost(host), host).toBe(false);
    }
  });
});

describe('LocalUnavailableButton', () => {
  it('looks disabled, stays hoverable, and explains why and how to test on iOS and Android', () => {
    render(
      <LocalUnavailableButton feature="passkey" className="w-full">
        Use a Passkey
      </LocalUnavailableButton>
    );
    const button = screen.getByRole('button', { name: /Use a Passkey/i });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // Not the `disabled` attribute: that would block the hover/focus/tap that opens the explanation.
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.textContent).toContain('Not available locally');

    const tooltip = screen.getByRole('tooltip');
    expect(button.getAttribute('aria-describedby')).toBe(tooltip.id);
    expect(tooltip.textContent).toContain(LOCAL_UNAVAILABLE_COPY.passkey.why);
    expect(tooltip.textContent).toContain('iPhone:');
    expect(tooltip.textContent).toContain('Android:');
    expect(tooltip.className).toContain('invisible');

    // Tapping (touch screens have no hover) toggles the explanation.
    fireEvent.click(button);
    expect(tooltip.className).not.toContain('invisible');
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Login on localhost vs the deployed site', () => {
  it('on localhost: Apple and passkey say "Not available locally"; Google stays live', () => {
    host.local = true;
    render(wrap(<Login />));

    for (const name of [/Sign in with Apple/i, /Use a Passkey/i]) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.textContent).toContain('Not available locally');
    }
    const tooltips = screen.getAllByRole('tooltip').map((t) => t.textContent ?? '');
    expect(tooltips.some((t) => t.includes(LOCAL_UNAVAILABLE_COPY.apple.why))).toBe(true);
    expect(tooltips.some((t) => t.includes(LOCAL_UNAVAILABLE_COPY.passkey.why))).toBe(true);

    const google = screen.getByRole('button', { name: /Sign in with Google/i });
    expect(google.getAttribute('aria-disabled')).toBeNull();
  });

  it('on the deployed site: the real Apple and passkey buttons render', () => {
    host.local = false;
    render(wrap(<Login />));

    for (const name of [/Sign in with Apple/i, /Use a Passkey/i]) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('aria-disabled')).toBeNull();
      expect(button.textContent).not.toContain('Not available locally');
    }
    expect(screen.queryAllByRole('tooltip')).toHaveLength(0);
  });
});
