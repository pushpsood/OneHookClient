// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pricing } from '../components/legal/Pricing';
import {
  ALL_FEATURE_ROWS,
  MEMBERSHIP_TIERS,
  formatInr,
  priceLabel,
} from '../config/membership.config';

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  render(
    <MemoryRouter>
      <Pricing />
    </MemoryRouter>
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Public pricing', () => {
  it('shows the same prices on the cards and in the comparison, including the free plan', () => {
    const table = within(screen.getByRole('table'));
    const monthly = screen.getByRole('button', { name: 'Monthly' });
    const annual = screen.getByRole('button', { name: /Annual/ });
    expect(monthly.getAttribute('aria-pressed')).toBe('true');

    for (const period of ['monthly', 'annual', 'monthly'] as const) {
      const selected = period === 'monthly' ? monthly : annual;
      fireEvent.click(selected);
      expect(selected.getAttribute('aria-pressed')).toBe('true');
      for (const tier of MEMBERSHIP_TIERS) {
        const card = within(screen.getByRole('article', { name: tier.displayName }));
        const price = priceLabel(tier, period);
        expect(table.getByText(price)).toBeTruthy();
        expect(
          card.getByText(
            (_, element) => element?.textContent?.replaceAll(' ', '') === price.replaceAll(' ', '')
          )
        ).toBeTruthy();
        const saved = tier.pricing.monthly * 12 - tier.pricing.annual;
        if (period === 'annual' && saved > 0) {
          expect(card.getByText('Save ' + formatInr(saved) + ' vs. paying monthly')).toBeTruthy();
        } else {
          expect(card.queryByText(/^Save /)).toBeNull();
        }
      }
    }
  });

  it('hides only shared features, then restores the whole comparison without changing the billing period', () => {
    const toggle = screen.getByRole('switch', { name: 'Show differences only' });
    const labels = () =>
      screen
        .getAllByRole('rowheader')
        .filter((th) => th.getAttribute('scope') === 'row')
        .map((th) => th.textContent);
    const all = ALL_FEATURE_ROWS.map((row) => row.label);
    fireEvent.click(screen.getByRole('button', { name: /Annual/ }));
    expect(labels()).toEqual(all);
    fireEvent.click(toggle);
    expect(labels()).toEqual(
      ALL_FEATURE_ROWS.filter((row) =>
        MEMBERSHIP_TIERS.some((t) => row.values[t.wire] !== row.values[MEMBERSHIP_TIERS[0].wire])
      ).map((row) => row.label)
    );
    fireEvent.click(toggle);
    expect(labels()).toEqual(all);
    expect(screen.getByRole('button', { name: /Annual/ }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });
});
