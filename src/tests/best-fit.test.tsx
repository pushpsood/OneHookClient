// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ReceivedLikesSort } from 'onehook-api-client';
import { ToastProvider } from '../components/common/Toast';
import { exampleIntroductions } from '../components/science/ScienceBestFit';
import { BestFitControls } from '../features/discovery/BestFitControls';
import { LikesYouView } from '../features/discovery/LikesYouView';
import { confirmIntroduction } from '../lib/confirm-introduction';
import { ApiError } from '../lib/api-client';
import { PreferencesApi } from '../api/preferences';
import { MatchingApi } from '../api/matching';
import { ProfileApi } from '../api/profile';
import { StateApi } from '../api/state';
import { sdkClient } from '../api/sdk-client';
import { useAppStore } from '../store/app-store';
import {
  MatchingMode,
  SubscriptionTier,
  UserState,
  type UserStateSnapshot,
  type UserPreferences,
} from '../types';

function member(over: Partial<UserStateSnapshot> = {}): UserStateSnapshot {
  return {
    userId: 'viewer',
    state: UserState.AVAILABLE,
    activeConnections: 0,
    subscriptionTier: SubscriptionTier.SUPER,
    effectiveCapacity: 1,
    selectionRequired: false,
    discoveryPaused: false,
    matching: { status: MatchingMode.ON, generation: 1 },
    matchingTabHidden: false,
    hooks: [],
    ...over,
  };
}
const readyUntil = new Date(Date.now() + 7200000).toISOString();
const likes = ['a', 'b', 'c', 'd'].map((fromUserId, index) => ({
  fromUserId,
  createdAt: new Date(index * 60000).toISOString(),
  comment: null,
  likeTargetType: 'BIO',
  likeTargetRef: null,
  introductionReason: 'Reason ' + fromUserId,
  introductionKey: 'key-' + fromUserId,
}));
function showLikes() {
  render(
    <MemoryRouter>
      <ToastProvider>
        <LikesYouView embedded />
      </ToastProvider>
    </MemoryRouter>
  );
}

describe('Best fit', () => {
  beforeEach(() => {
    useAppStore.setState({ userState: member() });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    useAppStore.setState({ userState: null });
  });

  it('the science example checks both radii and readiness before ranking', () => {
    const names = (priority: 'language' | 'interest', radius: number) =>
      exampleIntroductions(priority, radius)
        .filter((x) => x.fits)
        .map((x) => x.name);
    expect(names('interest', 20)).toEqual(['Leela', 'Sam']);
    expect(names('language', 20)).toEqual(['Sam', 'Leela']);
    expect(names('interest', 10)).toEqual(['Sam']);
    expect(names('interest', 4)).toEqual([]);
  });

  it('offers saved soft preferences, caps priorities and submits a separate opt-in', async () => {
    const refresh = vi.fn();
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue({
      preferredLanguages: ['Hindi'],
      interests: ['Music'],
      religion: 'OTHER',
      smoking: 'NO',
      drinking: 'NO',
      dealbreakers: ['smoking'],
    } as unknown as UserPreferences);
    const send = vi.spyOn(sdkClient, 'updatePreferences').mockResolvedValue({} as never);
    const { rerender } = render(<BestFitControls refresh={refresh} />);
    fireEvent.change(screen.getByLabelText(/What are you looking for/), {
      target: { value: 'PARTNERSHIP' },
    });
    fireEvent.click(await screen.findByText('Languages'));
    fireEvent.click(screen.getByText('Interests'));
    fireEvent.click(screen.getByText('Religion'));
    expect(screen.queryByText('Smoking')).toBeNull();
    expect(screen.getByText('Drinking').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByText('I’m ready for 72 hours'));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledWith({
      userId: 'viewer',
      readyForIntroductions: true,
      datingGoal: 'PARTNERSHIP',
      importantPreferences: ['preferredLanguages', 'interests', 'religion'],
    });
    rerender(<BestFitControls readyUntil={readyUntil} refresh={refresh} />);
    fireEvent.click(screen.getByText('Stop introductions'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenLastCalledWith({
      userId: 'viewer',
      readyForIntroductions: false,
      datingGoal: undefined,
      importantPreferences: undefined,
    });
  });

  it('does not send private introduction settings on ordinary preference updates', async () => {
    const send = vi.spyOn(sdkClient, 'updatePreferences').mockResolvedValue({} as never);
    await PreferencesApi.upsert('viewer', {
      readyUntil,
      datingGoal: 'MARRIAGE',
      importantPreferences: ['interests'],
      minAge: 21,
    });
    expect(send).toHaveBeenCalledWith({ userId: 'viewer', minAge: 21 });
  });

  it.each([
    { effectiveCapacity: 2 },
    { unarchiveReserved: true },
    { activeConnections: 1 },
    { discoveryPaused: true },
  ])('prevents activation when unavailable, but allows leaving (%o)', (over) => {
    useAppStore.setState({ userState: member(over) });
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue({} as UserPreferences);
    const { rerender } = render(<BestFitControls refresh={vi.fn()} />);
    expect(screen.queryByText('I’m ready for 72 hours')).toBeNull();
    rerender(<BestFitControls readyUntil={readyUntil} refresh={vi.fn()} />);
    expect(screen.getByText('Stop introductions')).toBeTruthy();
  });

  it('switches from ordinary likes to the first three server-ranked profiles, then expands', async () => {
    vi.spyOn(ProfileApi, 'getMatching').mockRejectedValue(new Error('no photo'));
    const list = vi
      .spyOn(MatchingApi, 'getReceivedLikes')
      .mockResolvedValueOnce({ likes: [], count: 0 })
      .mockResolvedValue({ likes, count: 4, readyUntil });
    showLikes();
    fireEvent.change(await screen.findByLabelText('Sort likes'), {
      target: { value: ReceivedLikesSort.BEST_FIT },
    });
    await screen.findByText('Reason a');
    expect(list).toHaveBeenLastCalledWith('BEST_FIT');
    expect(screen.getAllByText(/^Reason /).map((x) => x.textContent)).toEqual([
      'Reason a',
      'Reason b',
      'Reason c',
    ]);
    fireEvent.click(screen.getByText('See all 4 introductions'));
    expect(screen.getByText('Reason d')).toBeTruthy();
  });

  it('lets members return to ordinary likes if the backend lacks this sort', async () => {
    vi.spyOn(MatchingApi, 'getReceivedLikes')
      .mockResolvedValueOnce({ likes: [], count: 0 })
      .mockRejectedValueOnce(new ApiError('unsupported', 400))
      .mockResolvedValue({ likes: [], count: 0 });
    showLikes();
    fireEvent.change(await screen.findByLabelText('Sort likes'), { target: { value: 'BEST_FIT' } });
    fireEvent.click(await screen.findByText('Return to Most recent'));
    expect(((await screen.findByLabelText('Sort likes')) as HTMLSelectElement).value).toBe(
      'NEWEST'
    );
  });

  it('carries the current invitation to the SDK on like-back', async () => {
    const swipe = vi
      .spyOn(sdkClient, 'swipe')
      .mockResolvedValue({ matched: true, matchId: 'pending' } as never);
    await MatchingApi.like({
      targetId: 'a',
      likeTargetType: 'BIO',
      comment: 'Hello',
      introductionKey: likes[0].introductionKey,
    });
    expect(swipe).toHaveBeenCalledWith(
      expect.objectContaining({ direction: 'RIGHT', targetId: 'a', introductionKey: 'key-a' })
    );
  });

  it('waits for the right committed peer and refuses suspended or unrelated conversations', async () => {
    vi.useFakeTimers();
    const hook = {
      matchId: 'committed',
      peerId: 'a',
      origin: 'DISCOVERY' as const,
      hookedAt: 1,
      suspended: false,
    };
    const get = vi
      .spyOn(StateApi, 'getUserState')
      .mockResolvedValueOnce(member())
      .mockResolvedValue(member({ discoveryPaused: true, hooks: [hook] }));
    const result = confirmIntroduction('a');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe('committed');
    expect(await confirmIntroduction('b')).toBeUndefined();
    get.mockResolvedValue(member({ discoveryPaused: true, hooks: [{ ...hook, suspended: true }] }));
    expect(await confirmIntroduction('a')).toBeUndefined();
  });
});
