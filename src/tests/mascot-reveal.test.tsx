// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MascotReveal } from '../components/mascot/MascotReveal';
import { ChatbotWidget } from '../components/Chatbot/ChatbotWidget';
import { ORBITS } from '../components/science/ScienceDiagrams';

const watches = new Map<Element, (visible: boolean) => void>();

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
      observe(target: Element) {
        watches.set(target, (isIntersecting) => this.callback([{ target, isIntersecting }]));
      }
      unobserve(target: Element) {
        watches.delete(target);
      }
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  watches.clear();
  vi.unstubAllGlobals();
});

describe('Intelligence mascot', () => {
  it('shows the galaxy alone until the reveal point, then keeps the same portrait through playback', () => {
    const { container } = render(<MascotReveal focusGalaxy={false} />);
    const section = screen.getByRole('region', { name: 'Mr.OneHook' });
    const marker = container.querySelector('.oh-reveal-marker')!;
    const character = screen.getByRole('button', { name: 'Watch Mr.OneHook explain OneHook' });
    expect(section.dataset.visible).toBe('false');
    expect(character.closest('.oh-disc-hub')).toBeTruthy();
    // Both hands stay visible without the paint tools.
    expect(character.querySelectorAll('circle[r="5.5"]')).toHaveLength(2);
    expect(
      character.querySelector('g[transform^="translate(106, 31)"], g[transform="translate(12, 74)"]')
    ).toBeNull();
    expect(container.querySelectorAll('.oh-disc-plane .oh-spin')).toHaveLength(ORBITS.length);
    expect(screen.getByText(/your AI guide to OneHook/)).toBeTruthy();
    expect(screen.getByText('Follow Mr.OneHook')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();

    act(() => watches.get(marker)!(true));
    expect(section.dataset.visible).toBe('true');
    expect(watches.has(marker)).toBe(false);

    for (const opener of [character, screen.getByRole('button', { name: /Click to watch/ })]) {
      fireEvent.click(opener);
      const player = screen.getByTitle('OneHook explained');
      expect(player.getAttribute('src')).toContain('youtube-nocookie.com/embed/Vphot1Wxvx8');
      fireEvent.click(screen.getByRole('button', { name: 'Close video' }));
      expect(container.querySelector('iframe')).toBeNull();
      expect(container.querySelector('.oh-character')).toBe(character);
      expect(section.dataset.visible).toBe('true');
      expect(watches.has(marker)).toBe(false);
    }
  });

  it('only switches the chat launcher while the revealed portrait is on screen', () => {
    if (!document.elementsFromPoint) {
      document.elementsFromPoint = () => [];
      onTestFinished(() => {
        Reflect.deleteProperty(document, 'elementsFromPoint');
      });
    }
    const { container } = render(
      <>
        <div id="under-the-hood">
          <MascotReveal focusGalaxy={false} />
        </div>
        <ChatbotWidget />
      </>
    );
    const marker = container.querySelector('.oh-reveal-marker')!;
    const character = container.querySelector('.oh-character')!;
    const compact = () => container.querySelector('.chatbot-trigger.compact');

    // The galaxy can be entirely visible while the character remains hidden.
    act(() => watches.get(character)!(true));
    expect(compact()).toBeNull();
    act(() => watches.get(marker)!(true));
    expect(compact()).toBeTruthy();
    act(() => watches.get(character)!(false));
    expect(compact()).toBeNull();
    act(() => watches.get(character)!(true));
    expect(compact()).toBeTruthy();
    expect(watches.has(marker)).toBe(false);
  });

  it('immediately shows the controls when a keyboard user tabs in before the scroll trigger', () => {
    render(<MascotReveal focusGalaxy={false} />);
    const section = screen.getByRole('region', { name: 'Mr.OneHook' });
    const character = screen.getByRole('button', { name: 'Watch Mr.OneHook explain OneHook' });
    act(() => character.focus());
    expect(section.dataset.visible).toBe('true');
    expect(section.dataset.instant).toBe('true');
    expect(screen.getByRole('link', { name: 'Mr.OneHook on Instagram' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Mr.OneHook on YouTube' })).toBeTruthy();
  });
});
