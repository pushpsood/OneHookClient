// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PreferencesApi } from '../api/preferences';
import { ToastProvider } from '../components/common/Toast';
import { MatchPreferencesDialog } from '../features/discovery/MatchPreferencesDialog';
import { useAppStore } from '../store/app-store';
import { SubscriptionTier, type UserPreferences, type UserStateSnapshot } from '../types';

vi.mock('../features/profile/CurrentSuggestionCard', () => ({ SuggestionsSection: () => null }));
vi.mock('../features/profile/TraditionsSection', () => ({ TraditionsSection: () => null }));

const saved = {
  userId: 'viewer', minAge: 26, maxAge: 38, maxDistanceKm: 12,
  interestedInGenders: ['FEMALE'], dealbreakers: ['age', 'gender'],
} as UserPreferences;

function open(tier: SubscriptionTier) {
  useAppStore.setState({ userState: { subscriptionTier: tier } as UserStateSnapshot });
  const save = vi.spyOn(PreferencesApi, 'upsert').mockResolvedValue({} as never);
  render(<ToastProvider><MatchPreferencesDialog open userId="viewer" onClose={vi.fn()} /></ToastProvider>);
  return save;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAppStore.setState({ userState: null });
});

describe('Discovery age and distance', () => {
  it.each([[SubscriptionTier.MUST, 100], [SubscriptionTier.SUPER, 500], [SubscriptionTier.INFINITY, 500]] as const)(
    'loads saved limits and respects the %s cap', async (tier, cap) => {
      vi.spyOn(PreferencesApi, 'get').mockResolvedValue(saved);
      const save = open(tier);
      const distance = await screen.findByRole('slider', { name: 'Max distance' }) as HTMLInputElement;
      expect([distance.value, distance.min, distance.max]).toEqual(['12', '1', String(cap)]);
      expect(Boolean(screen.queryByText('Go farther with Super'))).toBe(cap === 100);
      expect((screen.getByLabelText('Min age') as HTMLInputElement).value).toBe('26');
      fireEvent.change(distance, { target: { value: String(cap) } });
      fireEvent.change(screen.getByLabelText('Max age'), { target: { value: '120' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
      await waitFor(() => expect(save).toHaveBeenCalledWith('viewer', { ...saved, maxAge: 120, maxDistanceKm: cap }));
    }
  );

  it('starts with the saved Show me choices and can update them without changing the limits', async () => {
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue(saved);
    const save = open(SubscriptionTier.SUPER);
    const women = await screen.findByRole('checkbox', { name: 'Women' }) as HTMLInputElement;
    expect(women.checked).toBe(true);
    fireEvent.click(women);
    expect(screen.getByText('No gender filter applied.')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Non-binary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('viewer', { ...saved, interestedInGenders: ['NON_BINARY'] }));
  });

  it('keeps saved values intact when an edit is blank or reversed', async () => {
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue({ ...saved, maxDistanceKm: 450 });
    const save = open(SubscriptionTier.MUST);
    const distance = await screen.findByRole('slider') as HTMLInputElement;
    expect(distance.value).toBe('100');
    for (const min of ['', '40', '17']) {
      fireEvent.change(screen.getByLabelText('Min age'), { target: { value: min } });
      fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
      expect(save).not.toHaveBeenCalled();
    }
  });

  it('refuses to save missing preferences, then reloads the real values', async () => {
    vi.spyOn(PreferencesApi, 'get').mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...saved, maxDistanceKm: undefined }).mockResolvedValueOnce(saved);
    const save = open(SubscriptionTier.MUST);
    for (let i = 0; i < 2; i++) {
      const retry = await screen.findByRole('button', { name: 'Retry' });
      expect((screen.getByRole('button', { name: 'Save preferences' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(retry);
    }
    expect((await screen.findByRole('slider') as HTMLInputElement).value).toBe('12');
    expect(save).not.toHaveBeenCalled();
  });
});
