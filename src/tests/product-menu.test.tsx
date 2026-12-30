// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductMenu } from '../components/common/ProductMenu';
import { useHeaderFit } from '../components/common/useHeaderFit';
import { SiteHeader } from '../components/common/SiteHeader';

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('OneHook product navigation', () => {
  it('centers the Mr.OneHook text link on the home page without selecting a product', () => {
    const { container } = render(
      <MemoryRouter>
        <ProductMenu />
      </MemoryRouter>
    );
    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/science',
      'https://mr.onehook.club/',
      '/messenger',
    ]);
    expect(links[1].querySelector('img')).toBeNull();
    expect(container.querySelector('[aria-current]')).toBeNull();
  });

  it.each([
    ['Science', '/science', 'Dating Science', 'Private Messenger'],
    ['Messenger', '/messenger', 'Private Messenger', 'Dating Science'],
  ])(
    'highlights the current page on %s and moves the selection on navigation',
    (title, path, current, next) => {
      render(
        <MemoryRouter initialEntries={[path]}>
          <SiteHeader pageTitle={title} />
        </MemoryRouter>
      );
      const menu = within(screen.getByRole('navigation', { name: 'OneHook products' }));
      const selected = () => menu.getByRole('link', { current: 'page' });
      expect(selected()).toBe(menu.getByRole('link', { name: current }));
      const other = menu.getByRole('link', { name: next });
      fireEvent.click(other);
      expect(selected()).toBe(other);
    }
  );

  it('preserves the simple page title on membership pricing', () => {
    render(
      <MemoryRouter initialEntries={['/pricing']}>
        <SiteHeader pageTitle="Pricing" />
      </MemoryRouter>
    );
    expect(screen.queryByRole('navigation', { name: 'OneHook products' })).toBeNull();
  });
});

it('uses the actual remaining width for the name, including gaps, padding and changing labels', () => {
  let measure: () => void;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(check: () => void) {
        measure = check;
      }
      observe() {}
      disconnect() {}
    }
  );
  function Header() {
    const { rowRef, middleRef, actionsRef, brandRef, compact } = useHeaderFit();
    return (
      <div ref={rowRef} style={{ paddingLeft: 10, paddingRight: 10, columnGap: 8 }}>
        <div ref={brandRef} />
        <div ref={middleRef} />
        <div ref={actionsRef} />
        <span>{compact ? 'Heart' : 'Heart and name'}</span>
      </div>
    );
  }
  const { container } = render(<Header />);
  const [row, brand, middle, actions] = container.querySelectorAll('div');
  const width = (element: HTMLElement, value: number) =>
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ width: value } as DOMRect);
  width(row, 476);
  width(brand, 120);
  width(middle, 140);
  width(actions, 180);
  act(() => measure());
  expect(screen.getByText('Heart and name')).toBeTruthy();
  width(actions, 180.5);
  act(() => measure());
  expect(screen.getByText('Heart')).toBeTruthy();
  width(middle, 0);
  width(row, 329);
  fireEvent(window, new Event('resize'));
  expect(screen.getByText('Heart and name')).toBeTruthy();
  width(brand, 123);
  act(() => measure());
  expect(screen.getByText('Heart')).toBeTruthy();
});
