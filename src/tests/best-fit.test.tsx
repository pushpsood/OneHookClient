// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ReceivedLikesSort } from 'onehook-api-client';
import { ToastProvider } from '../components/common/Toast';
import { exampleIntroductions } from '../components/science/science-example';
import { PrivateIntroductionFeedback } from '../features/chat/ChatContactInfoModal';
import { BestFitControls } from '../features/discovery/BestFitControls';
import { LikesYouView } from '../features/discovery/LikesYouView';
import { confirmIntroduction } from '../lib/confirm-introduction';
import { ApiError } from '../lib/api-client';
import { PreferencesApi } from '../api/preferences';
import { MatchingApi } from '../api/matching';
import { signalsTransport } from '../api/analytics';
import { setMatchingTiming } from '../lib/analytics/analytics';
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
        <LikesYouView />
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
    vi.unstubAllGlobals();
    useAppStore.setState({ userState: null });
  });

  it('lets a required goal exclude a stronger soft match in the example', () => {
    expect(exampleIntroductions('language', 20, true).filter(c => c.fits).map(c => c.name)).toEqual(['Isha']);
    expect(exampleIntroductions('interest', 3, true).filter(c => c.fits)).toHaveLength(0);
  });

  it('sends a strict requirement only on explicit opt-in', async () => {
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue({} as UserPreferences);
    const send = vi.spyOn(sdkClient, 'updatePreferences').mockResolvedValue({} as never);
    render(<BestFitControls refresh={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/What are you looking for/), { target: { value: 'MARRIAGE' } });
    fireEvent.click(screen.getByText('Require the same goal'));
    fireEvent.click(screen.getByText('I’m ready for 72 hours'));
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
      datingGoalMode: 'REQUIRED', datingGoal: 'MARRIAGE'
    })));
  });

  it('only offers private feedback inside a live discovery hook', async () => {
    const send = vi.spyOn(sdkClient, 'recordIntroductionOutcome').mockResolvedValue({} as never);
    useAppStore.setState({ userState: member({ hooks: [{
      matchId: 'hook', peerId: 'a', suspended: false, origin: 'DISCOVERY', hookedAt: Date.now() / 1000,
    }] }) });
    const { rerender } = render(<PrivateIntroductionFeedback matchId="fake" />);
    expect(screen.queryByText('Yes')).toBeNull();
    rerender(<PrivateIntroductionFeedback matchId="hook" />);
    fireEvent.click(screen.getByText('No'));
    await screen.findByText(/Saved privately/);
    expect(send).toHaveBeenCalledWith({ action: 'FEEDBACK', matchId: 'hook', answer: 'NO' });
  });

  it('the science example checks both radii and readiness before ranking', () => {
    const names = (priority: 'language' | 'interest', radius: number) =>
      exampleIntroductions(priority, radius)
        .filter((x) => x.fits)
        .map((x) => x.name);
    expect(names('interest', 20)).toEqual(['Isha', 'Tara']);
    expect(names('language', 20)).toEqual(['Tara', 'Isha']);
    expect(names('interest', 3)).toEqual(['Tara']);
    expect(names('interest', 2)).toEqual([]);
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
      datingGoalMode: 'PREFERRED',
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
      datingGoalMode: 'REQUIRED',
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

  it('opens a modal above the Best Fit profile and keeps a cancelled confirmation editable', async () => {
    useAppStore.setState({ userState: member({
      pending: { hookRequestsIn: 1, hookRequestsOut: 0, archiveRequestsIn: 0, archiveRequestsOut: 0 },
    }) });
    vi.spyOn(MatchingApi, 'getReceivedLikes')
      .mockResolvedValueOnce({ likes: [], count: 0 })
      .mockResolvedValue({ likes: [likes[0]], count: 1, readyUntil });
    vi.spyOn(ProfileApi, 'getMatching').mockResolvedValue({ userId: 'a', displayName: 'Reader', pictures: [] } as never);
    vi.spyOn(MatchingApi, 'rosesRemaining').mockResolvedValue({ remaining: 0 } as never);
    const submit = vi.spyOn(MatchingApi, 'like').mockRejectedValue(new Error('offline'));
    showLikes();
    fireEvent.change(await screen.findByLabelText('Sort likes'), { target: { value: 'BEST_FIT' } });
    fireEvent.click(await screen.findByText('Reader'));
    fireEvent.click(await screen.findByText('Like back'));
    const editor = await screen.findByRole('dialog', { name: /Comment on Reader/ });
    // JSDOM cannot simulate the inert background that showModal() enforces in browsers.
    expect(editor.matches('dialog[open]')).toBe(true);
    const draft = within(editor).getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'A question about your favourite weekend walk' } });
    fireEvent.click(within(editor).getByText('Send Like'));
    const guard = await screen.findByRole('dialog', { name: 'Connect with Reader?' });
    fireEvent.click(within(guard).getByText('Cancel'));
    expect(submit).not.toHaveBeenCalled();
    expect(draft.disabled).toBe(false);
    expect(draft.value).toBe('A question about your favourite weekend walk');
    fireEvent.change(draft, { target: { value: 'An edited question about your weekend walk' } });
    fireEvent.click(within(editor).getByText('Send Like'));
    fireEvent.click(await screen.findByText('Continue'));
    await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      targetId: 'a', introductionKey: 'key-a', comment: 'An edited question about your weekend walk',
    })));
  });

  it('shows the first usable profile while another profile is pending', async () => {
    vi.spyOn(MatchingApi, 'getReceivedLikes').mockResolvedValue({ likes, count: likes.length });
    vi.spyOn(ProfileApi, 'getMatching').mockImplementation(async (id) =>
      id === 'a' ? { userId: id, displayName: 'Fast reader', pictures: [] } as never : new Promise<never>(() => {}));
    vi.stubGlobal('localStorage', window.sessionStorage);
    const send = vi.spyOn(signalsTransport, 'send').mockResolvedValue(undefined);
    try {
      expect(setMatchingTiming(true)).toBe(true);
      showLikes();
      expect(await screen.findByText('Fast reader')).toBeTruthy();
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const sample = send.mock.calls[0][0][0];
      expect(sample.type).toBe('deck_performance');
      expect(sample.attributes).toEqual({
        mode: 'LIKES', result: 'CARD', more: false, apiMs: expect.any(Number),
        visibleMs: expect.any(Number), profileMs: expect.any(Number),
      });
    } finally {
      setMatchingTiming(false);
      vi.unstubAllGlobals();
    }
  });

  it('reports only a displayed position, once per invitation, even if observation fails', async () => {
    const send = vi.spyOn(sdkClient, 'recordIntroductionOutcome').mockRejectedValue(new Error('offline'));
    vi.spyOn(ProfileApi, 'getMatching').mockRejectedValue(new Error('no photo'));
    vi.spyOn(MatchingApi, 'getReceivedLikes')
      .mockResolvedValueOnce({ likes: [], count: 0 })
      .mockResolvedValue({ likes, count: 4, readyUntil });
    const watched = new Set<Element>();
    let emit: (ratio: number) => void = () => { throw new Error('missing observer'); };
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        emit = (ratio) => callback([{
          target: [...watched][1], isIntersecting: true, intersectionRatio: ratio,
        }]);
      }
      observe(el: Element) { watched.add(el); }
      disconnect() { watched.clear(); }
    });
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    showLikes();
    fireEvent.change(await screen.findByLabelText('Sort likes'), { target: { value: 'BEST_FIT' } });
    await waitFor(() => expect(watched.size).toBe(3));
    emit(0.49);
    expect(send).not.toHaveBeenCalled();
    emit(0.5);
    emit(1);
    expect(send).toHaveBeenCalledExactlyOnceWith({ action: 'VISIBLE', position: 2 });
    expect(screen.getByText('Reason b')).toBeTruthy();
  });

  it('drops an unavailable profile without passing and fills the visible list in order', async () => {
    vi.spyOn(ProfileApi, 'getMatching').mockImplementation(async userId => {
      if (userId === 'b') throw new ApiError('Unavailable', 404, 'NOT_FOUND');
      return { userId, displayName: userId };
    });
    const pass = vi.spyOn(MatchingApi, 'pass');
    vi.spyOn(MatchingApi, 'getReceivedLikes')
      .mockResolvedValueOnce({ likes: [], count: 0 })
      .mockResolvedValue({ likes, count: 4, readyUntil });
    showLikes();
    fireEvent.change(await screen.findByLabelText('Sort likes'), { target: { value: ReceivedLikesSort.BEST_FIT } });
    await screen.findByText('Reason d');
    expect(screen.getAllByText(/^Reason /).map(x => x.textContent)).toEqual(['Reason a', 'Reason c', 'Reason d']);
    expect(pass).not.toHaveBeenCalled();
  });

  it('switches from ordinary likes to the first three server-ranked profiles, then expands', async () => {
    vi.spyOn(ProfileApi, 'getMatching').mockRejectedValue(new Error('no photo'));
    const observe = vi.spyOn(sdkClient, 'recordIntroductionOutcome').mockResolvedValue({} as never);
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
    expect(observe).toHaveBeenCalledWith({ action: 'EXPANDED', position: undefined });
  });

  it('appends another ranked page once and keeps the first three in place', async () => {
    vi.spyOn(ProfileApi, 'getMatching').mockRejectedValue(new Error('no photo'));
    vi.spyOn(sdkClient, 'recordIntroductionOutcome').mockResolvedValue({} as never);
    const list = vi.spyOn(MatchingApi, 'getReceivedLikes')
      .mockResolvedValueOnce({ likes: [], count: 0 })
      .mockResolvedValueOnce({ likes: likes.slice(0, 3), count: 4, readyUntil, nextPageToken: 'cursor' })
      .mockResolvedValueOnce({ likes: likes.slice(2), count: 4, readyUntil });
    showLikes();
    fireEvent.change(await screen.findByLabelText('Sort likes'), { target: { value: 'BEST_FIT' } });
    fireEvent.click(await screen.findByText('See more introductions'));
    await screen.findByText('Reason d');
    expect(list).toHaveBeenLastCalledWith('BEST_FIT', 'cursor');
    expect(screen.getAllByText(/^Reason /).map((x) => x.textContent)).toEqual([
      'Reason a', 'Reason b', 'Reason c', 'Reason d',
    ]);
    expect(screen.queryByText('See more introductions')).toBeNull();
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
