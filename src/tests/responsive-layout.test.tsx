// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'motion/react';
import { MemoryRouter } from 'react-router-dom';
import { SiteFooter } from '../components/common/SiteFooter';
import { TopBar } from '../app/TopBar';
import { BottomTabBar } from '../app/BottomTabBar';
import { ToastProvider, useToast } from '../components/common/Toast';
import { MembershipCompareModal } from '../features/profile/MembershipCompareModal';
import { ChatbotWidget } from '../components/Chatbot/ChatbotWidget';
import { Pricing } from '../components/legal/Pricing';
import { useAppStore } from '../store/app-store';
import { SubscriptionTier } from '../types';

MotionGlobalConfig.skipAnimations = true;

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

function readProjectFile(rel: string): string {
  return readFileSync(resolve(ROOT, rel), 'utf8');
}

function ToastTrigger() {
  const { showToast } = useToast();
  return (
    <button type="button" onClick={() => showToast('Responsive status message', 'info')}>
      Trigger toast
    </button>
  );
}

describe('Responsive & cross-viewport layout invariants', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    if (typeof globalThis.CSS === 'undefined') {
      (globalThis as unknown as { CSS: typeof CSS }).CSS = {
        escape: (v: string) => v.replace(/[^\w-]/g, '\\$&'),
      } as typeof CSS;
    } else if (typeof globalThis.CSS.escape !== 'function') {
      globalThis.CSS.escape = (v: string) => v.replace(/[^\w-]/g, '\\$&');
    }
    if (typeof document.elementsFromPoint !== 'function') {
      document.elementsFromPoint = () => [];
    }
    if (typeof Element.prototype.scrollIntoView !== 'function') {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('configures viewport-fit=cover, xs breakpoint, 100dvh, and height-guarded split variant', () => {
    const html = readProjectFile('index.html');
    const css = readProjectFile('src/index.css');

    expect(html).toContain('viewport-fit=cover');
    expect(css).toContain('--breakpoint-xs: 30rem');
    expect(css).toContain('min-height: 100dvh');
    expect(css).toMatch(
      /@custom-variant split\s*\{\s*@media\s*\(min-width:\s*1024px\),\s*\(min-width:\s*720px\)\s+and\s+\(min-height:\s*460px\)/
    );
  });

  it('clips the chat profile artwork at the rounded cover', () => {
    const css = readProjectFile('src/features/profile/profile.css');
    const cover = css.match(/\.profile-cover\s*\{([^}]*)\}/)?.[1];
    expect(cover).toContain('border-radius:');
    expect(cover).toContain('overflow: clip');
  });

  it('uses the app canvas behind mobile browser bars and protects touch fields from focus zoom', () => {
    const css = readProjectFile('src/index.css');
    for (const tag of ['html', 'body']) {
      const rule = css.match(new RegExp('^' + tag + '\\s*\\{([^}]*)\\}', 'm'))?.[1];
      expect(rule).toContain('background-color: var(--color-bg)');
    }
    const touchRule = css.match(/@media [^{]*\(any-pointer: coarse\)\s*\{([^}]+)/)?.[1];
    expect(touchRule).toContain(':is(input, select, textarea):not(');
    expect(touchRule).toContain('font-size: max(16px, 1em)');
  });

  it('TopBar reserves a separate row for chat controls on small screens', () => {
    const { container } = render(
      <TopBar
        paidTierName="Pro Tier"
        activeTab="MATCHES"
        onNavigateToDiscovery={() => {}}
      />
    );

    const centerSlot = container.querySelector('#topbar-center-slot');
    expect(centerSlot).not.toBeNull();
    expect(centerSlot?.className).toContain('flex-1');
    expect(centerSlot?.className).toContain('min-w-0');
    const tools = container.querySelector('header #topbar-chat-tools');
    expect(tools?.className).toContain('basis-full');
    expect(tools?.className).toContain('flex-1');
    expect(screen.getByText('Pro Tier')).toBeTruthy();
  });

  it('keeps attribution on sign-in and only the short copyright and legal links in the app', () => {
    const footer = (inApp: boolean) => (
      <MemoryRouter><SiteFooter compact inApp={inApp} /></MemoryRouter>
    );
    const { rerender, container } = render(footer(true));
    expect(container.textContent).toContain('© 2026 OneHook.');
    expect(container.textContent).not.toMatch(/All rights reserved|Saha Equation/);
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['Privacy', 'Terms', 'Contact']);
    rerender(footer(false));
    expect(container.textContent).toContain('All rights reserved.');
    expect(screen.getByRole('link', { name: 'Saha Equation Technologies' })).toBeTruthy();
  });

  it('BottomTabBar supports maximum tab density cleanly at 320px width with compact cells and anchored badges', () => {
    const { container } = render(
      <BottomTabBar
        activeTab="MATCHES"
        tabs={['DISCOVERY', 'LIKES', 'MATCHES', 'PROFILE', 'SETTINGS']}
        onTabChange={() => {}}
        unreadCount={4}
        likesCount={7}
      />
    );

    const buttons = Array.from(container.querySelectorAll('nav button'));
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Discover', 'Likes', 'Messages', 'Profile', 'Settings',
    ]);
    expect(buttons.filter((button) => button.hasAttribute('aria-current'))).toEqual([buttons[2]]);
    expect(buttons[1].getAttribute('aria-description')).toBe('7 pending likes');
    expect(buttons[2].getAttribute('aria-description')).toBe('4 unread conversations');
    for (const btn of buttons) {
      expect(btn.className).toContain('min-w-0');
      expect(btn.className).toContain('px-1');
    }
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
  });

  it('Toast uses inset mobile placement instead of fixed 300px minimum width on phones', () => {
    render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>
    );

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Trigger toast' }));
    });

    const status = screen.getByRole('status');
    expect(status.className).toContain('w-full');
    expect(status.className).toContain('sm:min-w-[300px]');
    expect(status.parentElement?.className).toContain('left-4');
    expect(status.parentElement?.className).toContain('right-4');
    expect(status.parentElement?.className).toContain('sm:left-auto');
  });

  it('MembershipCompareModal preserves dialog gutters and places narrow feature labels above all three plans', () => {
    useAppStore.setState((s) => ({
      ...s,
      userState: { ...(s.userState ?? {}), subscriptionTier: SubscriptionTier.MUST } as typeof s.userState,
    }));

    const { container } = render(
      <ToastProvider>
        <MembershipCompareModal open onClose={() => {}} />
      </ToastProvider>
    );

    const dialog = container.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.className).toContain('w-[calc(100%-2rem)]');
    expect(dialog?.className.split(/\s+/)).not.toContain('w-full');

    const table = container.querySelector('table');
    expect(table).not.toBeNull();
    expect(table?.className).toContain('grid-cols-3');
    expect(table?.querySelectorAll('th[scope="col"]')).toHaveLength(4);
    expect(table?.querySelector('th[scope="row"]')?.className).toContain('col-span-3');
  });

  it('ChatbotWidget and ChatbotWidget.css adapt drawer width and height to small & short screens', () => {
    const css = readProjectFile('src/components/Chatbot/ChatbotWidget.css');
    expect(css).toContain('width: min(350px, calc(100vw - 2rem))');
    expect(css).toContain('height: clamp(280px, 50dvh, 500px)');
    expect(css).toContain('max-height: calc(100dvh - 2rem)');

    const { container } = render(<ChatbotWidget isVisible />);
    const trigger = container.querySelector('.chatbot-trigger');
    expect(trigger).not.toBeNull();

    act(() => {
      fireEvent.click(trigger!);
    });

    const chatColumn = container.querySelector('.chatbot-window > div');
    expect(chatColumn).not.toBeNull();
    expect(chatColumn?.className).toContain('w-full');
    expect(chatColumn?.className).toContain('min-w-0');
    expect(chatColumn?.className).not.toContain('w-[350px]');
  });

  it('Pricing keeps 3-column grid at lg+ and Messenger gates spacious stage layout by viewport height', () => {
    const messengerSrc = readProjectFile('src/components/messenger/Messenger.tsx');
    expect(messengerSrc).toContain('[@media(min-width:640px)_and_(min-height:600px)]:text-5xl');
    expect(messengerSrc).toContain('outer.clientWidth / w');

    const { container } = render(
      <MemoryRouter>
        <Pricing />
      </MemoryRouter>
    );

    const tierGrid = container.querySelector('.lg\\:grid-cols-3');
    expect(tierGrid).not.toBeNull();
    const popularBadge = screen.getByText(/Most popular/i);
    expect(popularBadge.className).toContain('whitespace-nowrap');
    const desktopTable = container.querySelector('table');
    expect(desktopTable?.className).toContain('min-w-[560px]');
  });
});
