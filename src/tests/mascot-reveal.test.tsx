// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MascotReveal } from '../components/mascot/MascotReveal';
import { ChatbotWidget } from '../components/Chatbot/ChatbotWidget';
import { fitScienceDisc, SLANT_DEG } from '../components/science/ScienceHero';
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
  it('fits the same tilted Science disc on resize without stretching it on ultrawide screens', () => {
    const measure = vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect');
    onTestFinished(() => measure.mockRestore());
    let resize: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(el: HTMLElement) {
        if (el.classList.contains('oh-galaxy')) resize = this.callback;
      }
      disconnect() {}
    });

    measure.mockReturnValue(new DOMRect(0, 0, 390, 312));
    const { container } = render(<MascotReveal focusGalaxy={false} />);
    const hub = container.querySelector<HTMLElement>('.oh-disc-hub')!;
    const plane = container.querySelector<HTMLElement>('.oh-disc-plane')!;
    const checkFit = (width: number, height: number) => {
      const { tilt, orbitScale } = fitScienceDisc(width, height);
      expect(plane.style.left).toBe(width / 2 + 'px');
      expect(plane.style.top).toBe(height / 2 + 'px');
      expect(plane.style.transform).toBe(`rotate(${SLANT_DEG}deg) scaleY(${tilt})`);
      expect(hub.style.height).toBe(hub.style.width);
      // Compare the tip with both radius-12 lobes in the original 38 × 36 drawing.
      const mark = hub.querySelector<HTMLImageElement>('.oh-disc-logo')!;
      const size = parseFloat(mark.style.width);
      const unit = size / 38;
      const left = parseFloat(mark.style.left);
      const top = parseFloat(mark.style.top) + unit; // vertical letterbox in the square image
      const tip = top + 36 * unit - 50;
      for (const x of [12, 26]) {
        const lobe = Math.hypot(left + x * unit - 50, top + 12 * unit - 50) + 12 * unit;
        expect(lobe).toBeCloseTo(tip, 1);
        expect(lobe).toBeLessThan(50);
      }
      const rings = plane.querySelectorAll<HTMLElement>('.oh-spin');
      expect(rings).toHaveLength(ORBITS.length);
      rings.forEach((ring, i) => {
        const orbit = ORBITS[i];
        expect(ring.style.width).toBe(ring.style.height);
        expect(parseFloat(ring.style.width)).toBeCloseTo(2 * (orbit.radius + 6) * orbitScale);
        expect(ring.querySelectorAll('circle')).toHaveLength(orbit.points.length + 1);
      });
      return rings[0].style.width;
    };

    const phone = checkFit(390, 312);
    const resizeTo = (width: number) => {
      measure.mockReturnValue(new DOMRect(0, 0, width, 532));
      act(() => resize());
      return checkFit(width, 532);
    };
    const desktop = resizeTo(1600);
    expect(desktop).not.toBe(phone);
    // Both desktop widths are height-limited, so extra width only changes the margins.
    expect(resizeTo(3200)).toBe(desktop);
  });

  it('keeps the Science rotation running across focus changes and pauses off screen', () => {
    const { container, rerender } = render(<MascotReveal focusGalaxy={false} />);
    const galaxy = container.querySelector<HTMLElement>('.oh-galaxy')!;
    const rings = galaxy.querySelectorAll<HTMLElement>('.oh-spin');
    const checkSpin = (state: string) => {
      expect(rings).toHaveLength(ORBITS.length);
      rings.forEach((ring, i) => {
        expect(ring.style.animationPlayState).toBe(state);
        expect(ring.style.animationDuration).toBe(`${ORBITS[i].duration}s`);
        expect(ring.style.animationDirection).toBe(ORBITS[i].direction > 0 ? 'normal' : 'reverse');
      });
    };
    expect(galaxy.querySelector('.oh-disc-layer .oh-disc-hub')).toBeNull();
    checkSpin('paused');
    act(() => watches.get(galaxy)!(true));
    expect(galaxy.dataset.focused).toBe('false');
    checkSpin('running');
    rerender(<MascotReveal focusGalaxy />);
    expect(galaxy.dataset.focused).toBe('true');
    expect(galaxy.querySelector('.oh-spin')).toBe(rings[0]);
    checkSpin('running');
    act(() => watches.get(galaxy)!(false));
    checkSpin('paused');
  });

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
