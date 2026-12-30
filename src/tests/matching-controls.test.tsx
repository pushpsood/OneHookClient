// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  act,
  cleanup,
  render,
  renderHook,
  fireEvent,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import {
  MatchingContext,
  blocksMatching,
  secondsRemaining,
  type MatchingSession,
} from '../features/matching/controls';
import { CommitmentBanner } from '../features/matching/CommitmentBanner';
import { MatchingOptions } from '../features/matching/MatchingOptions';
import { SwitchHookDialog } from '../features/matching/SwitchHookDialog';
import { MatchingFilters, changeFilter } from '../features/matching/MatchingFilters';
import { sdkClient } from '../api/sdk-client';
import { StateApi } from '../api/state';
import { PreferencesApi } from '../api/preferences';
import { ToastProvider } from '../components/common/Toast';
import { usePreferences } from '../hooks/use-api';
import { notificationEffect } from '../lib/notification-effects';
import { useAppStore } from '../store/app-store';
import type { UserPreferences, UserStateSnapshot } from '../types';

const waiting = {
  matchId: 'a',
  opened: true,
  committed: false,
  peerCommitted: false,
  dueAt: 172900,
  outcome: 'WAITING',
};
function context(patch: Partial<MatchingSession['controls']> = {}): MatchingSession {
  return {
    checking: false,
    failed: false,
    refresh: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(undefined),
    act: vi.fn().mockResolvedValue(undefined),
    controls: {
      enabled: true,
      paused: false,
      unmatchAtExpiry: false,
      activeMatchId: 'a',
      commitment: waiting,
      serverTime: 100,
      receivedAt: Date.now(),
      ...patch,
    },
  };
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAppStore.setState({ userState: null });
});
describe('matching preferences', () => {
  it('defaults new answers to strict, preserves soft changes and drops stale priorities', () => {
    const start = {
      userId: 'me',
      dealbreakers: ['familyPlans'],
      importantPreferences: ['exercise'],
    };
    const first = changeFilter(start, 'smoking', { smoking: 'NEVER' });
    expect(first.dealbreakers).toEqual(['familyPlans', 'smoking']);
    const soft = changeFilter(first, 'smoking', {}, false);
    const edit = changeFilter(
      { ...soft, importantPreferences: ['exercise', 'smoking'] },
      'smoking',
      { smoking: 'SOCIALLY' }
    );
    expect(edit.dealbreakers).toEqual(['familyPlans']);
    expect(changeFilter(edit, 'smoking', {}, true).importantPreferences).toEqual(['exercise']);
    const cleared = changeFilter(edit, 'smoking', { smoking: undefined });
    expect(cleared.importantPreferences).toEqual(['exercise']);
    expect(changeFilter(cleared, 'smoking', { smoking: 'NEVER' }).dealbreakers).toContain(
      'smoking'
    );
  });
  it('keeps height boundaries independent when editing an old grouped requirement', () => {
    const initial = { userId: 'me', minHeight: 150, maxHeight: 190, dealbreakers: ['height'] };
    const edited = changeFilter(initial, 'minHeight', {}, false);
    expect(edited.dealbreakers).toEqual(['maxHeight']);
    expect(changeFilter(edited, 'minHeight', { minHeight: 160 }).dealbreakers).toEqual([
      'maxHeight',
    ]);
    const cleared = changeFilter({ ...edited, importantPreferences: ['minHeight'] }, 'minHeight', {
      minHeight: undefined,
    });
    expect(cleared.importantPreferences).toEqual([]);
    expect(cleared.dealbreakers).toEqual(['maxHeight']);
  });
  it('keeps dating goal independent of structure and supports open, required and preferred', () => {
    const p = { userId: 'me', relationshipType: 'MONOGAMOUS' };
    const first = changeFilter(p, 'datingGoal', { datingGoal: 'PARTNERSHIP' });
    expect(first.datingGoalMode).toBe('REQUIRED');
    const soft = changeFilter(first, 'datingGoal', {}, false);
    expect(changeFilter(soft, 'datingGoal', { datingGoal: 'CASUAL' }).datingGoalMode).toBe(
      'PREFERRED'
    );
    expect(changeFilter(soft, 'datingGoal', { datingGoal: 'EXPLORING' })).toMatchObject({
      ...p,
      datingGoalMode: 'OPEN',
    });
  });
  it('only offers priorities for up to three selected soft choices', () => {
    function Form() {
      const [p, set] = useState<UserPreferences>({
        userId: 'me',
        smoking: 'NEVER',
        drinking: 'SOCIALLY',
        exercise: 'ACTIVE',
        politicalView: 'OTHER',
        importantPreferences: ['smoking', 'drinking', 'exercise'],
      });
      return <MatchingFilters prefs={p} paid onChange={set} />;
    }
    render(<Form />);
    expect((screen.getByLabelText('Politics priority') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Smoking dealbreaker'));
    expect(screen.queryByLabelText('Smoking priority')).toBeNull();
    expect((screen.getByLabelText('Politics priority') as HTMLInputElement).disabled).toBe(false);
  });
  it('keeps advanced controls paid while offering a dating goal', () => {
    render(<MatchingFilters prefs={{ userId: 'me' }} paid={false} onChange={vi.fn()} />);
    expect(screen.queryByLabelText('Smoking')).toBeNull();
    expect(screen.getByLabelText('Dating intention')).toBeTruthy();
  });
  it('sends versioned preferences and keeps activity writes separate', async () => {
    const write = vi.spyOn(sdkClient, 'updatePreferences').mockResolvedValue({} as never);
    const prefs = {
      preferenceVersion: 0,
      datingGoal: 'MARRIAGE',
      datingGoalMode: 'REQUIRED',
      importantPreferences: ['exercise'],
      dealbreakers: ['smoking'],
      hidePastHooks: true,
    };
    await PreferencesApi.upsert('me', { ...prefs, readyUntil: 'past' });
    expect(write).toHaveBeenCalledWith({ ...prefs, userId: 'me' });
    await PreferencesApi.recordActivity('me', 'LIKES');
    expect(write).toHaveBeenLastCalledWith({ userId: 'me', matchingActivity: 'LIKES' });
  });
  it('refreshes after a conflict before allowing a subsequent merged save', async () => {
    const read = vi
      .spyOn(PreferencesApi, 'get')
      .mockResolvedValueOnce({ userId: 'me', preferenceVersion: 2 })
      .mockResolvedValue({ userId: 'me', preferenceVersion: 3, smoking: 'NEVER' });
    const write = vi
      .spyOn(PreferencesApi, 'upsert')
      .mockRejectedValueOnce({ status: 409 })
      .mockResolvedValue({ preferenceVersion: 4 } as never);
    const { result } = renderHook(() => usePreferences('me', true));
    await waitFor(() => expect(result.current.prefs?.preferenceVersion).toBe(2));
    await act(async () => {
      await expect(result.current.save({ minAge: 24 })).rejects.toMatchObject({ status: 409 });
    });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => result.current.save({ minAge: 25 }));
    expect(write).toHaveBeenLastCalledWith('me', {
      userId: 'me',
      preferenceVersion: 3,
      smoking: 'NEVER',
      minAge: 25,
    });
    expect(result.current.prefs?.preferenceVersion).toBe(4);
  });
});
describe('like-based commitment', () => {
  it('uses elapsed time from the server response, irrespective of local wall clock', () => {
    const controls = context().controls!;
    expect(secondsRemaining(controls, controls.receivedAt + 1000)).toBe(172799);
    expect(secondsRemaining(controls, controls.receivedAt + 172801000)).toBe(0);
  });
  it('does not mark a covered conversation opened or count a background read as a commitment', async () => {
    const session = context({ commitment: { ...waiting, opened: false } });
    const banner = (visible: boolean) => (
      <MatchingContext.Provider value={session}>
        <CommitmentBanner matchId="a" peerName="Priya" visible={visible} />
      </MatchingContext.Provider>
    );
    const { rerender } = render(banner(false));
    expect(session.act).not.toHaveBeenCalled();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    rerender(banner(true));
    expect(session.act).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(session.act).toHaveBeenCalledWith('a', 'OPEN'));
    expect(session.act).toHaveBeenCalledTimes(1);
  });
  it('shows the private timer choice and requires confirmation even for the first commitment', () => {
    const session = context({ unmatchAtExpiry: true });
    render(
      <MatchingContext.Provider value={session}>
        <CommitmentBanner matchId="a" peerName="Priya" visible />
      </MatchingContext.Provider>
    );
    fireEvent.click(screen.getByText('How the 48 hours work'));
    expect(screen.getByText(/private choice in Settings is “Unmatch”/)).toBeTruthy();
    expect(screen.getByText(/both opened the chat and both allow it/)).toBeTruthy();
    fireEvent.click(screen.getByText('Commit'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(session.act).not.toHaveBeenCalled();
  });
  it.each<[string, string | undefined]>([
    ['EXPIRED', 'Time ran out. This match has ended.'],
    ['AUTOMATIC', 'You continued together automatically.'],
    ['MUTUAL', 'You both committed.'],
    ['UNKNOWN', undefined],
  ])('only announces the actual resolution for %s', (outcome, message) => {
    const session = context({ commitment: { ...waiting, outcome } });
    render(
      <MatchingContext.Provider value={session}>
        <CommitmentBanner matchId="a" peerName="Priya" visible />
      </MatchingContext.Provider>
    );
    expect(screen.queryByRole('status')?.textContent).toBe(message);
    expect(screen.queryByText('Commit')).toBeNull();
  });
  it('shows the peer notice and waits for confirmation to commit back', () => {
    const session = context({ commitment: { ...waiting, peerCommitted: true } });
    render(
      <MatchingContext.Provider value={session}>
        <CommitmentBanner matchId="a" peerName="Priya" visible />
      </MatchingContext.Provider>
    );
    expect(screen.getByText('Priya committed to you.')).toBeTruthy();
    fireEvent.click(screen.getByText('Commit back'));
    expect(session.act).not.toHaveBeenCalled();
    expect(screen.getByText(/other pending likes, roses/)).toBeTruthy();
    fireEvent.click(screen.getByText('Confirm commitment'));
    expect(session.act).toHaveBeenCalledWith('a', 'COMMIT');
  });
  it('does not render a timer for ordinary requests, archives or other chats', () => {
    const { rerender } = render(
      <MatchingContext.Provider value={context({ commitment: undefined })}>
        <CommitmentBanner matchId="a" peerName="Priya" visible />
      </MatchingContext.Provider>
    );
    expect(screen.queryByText(/Time to commit/)).toBeNull();
    rerender(
      <MatchingContext.Provider value={context()}>
        <CommitmentBanner matchId="b" peerName="Priya" visible />
      </MatchingContext.Provider>
    );
    expect(screen.queryByText(/Time to commit/)).toBeNull();
  });
  it('refreshes controls and routes a live commitment change to the correct chat', () => {
    expect(
      notificationEffect({
        kind: 'COMMITMENT_CHANGED',
        id: 'n',
        matchId: 'a',
        userId: 'me',
        title: '',
        body: '',
        createdAt: 10,
      })
    ).toMatchObject({ refreshControls: true, destination: { kind: 'conversation', matchId: 'a' } });
  });
  it('applies pause and expiry changes separately', async () => {
    const session = context();
    render(
      <ToastProvider>
        <MatchingContext.Provider value={session}>
          <MatchingOptions onChanged={vi.fn()} />
        </MatchingContext.Provider>
      </ToastProvider>
    );
    fireEvent.change(screen.getByLabelText('When the 48 hours end'), {
      target: { value: 'unmatch' },
    });
    expect(session.save).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByText('Save choice')));
    expect(session.save).toHaveBeenCalledWith({ unmatchAtExpiry: true });
    await act(async () => fireEvent.click(screen.getByText('Pause matching')));
    expect(session.save).toHaveBeenCalledWith({ paused: true });
  });
});
describe('reserved connection', () => {
  const target = {
    kind: 'USERNAME' as const,
    requestId: 'r',
    currentId: 'archive',
    reserved: true,
  };
  const reserved = context({
    activeMatchId: undefined,
    commitment: undefined,
    reservedArchiveId: 'archive',
  });
  it('blocks either a reservation, an active chat or a manual pause', () => {
    expect(blocksMatching(null, reserved.controls)).toBe(true);
    expect(blocksMatching(null, context().controls)).toBe(true);
    expect(blocksMatching(null, context({ activeMatchId: undefined, paused: true }).controls)).toBe(
      true
    );
    expect(blocksMatching(null, context({ activeMatchId: undefined }).controls)).toBe(false);
  });
  it('hides likes when the hook arrives before the control snapshot', () => {
    const state = { hooks: [{ matchId: 'new' }] } as UserStateSnapshot;
    expect(blocksMatching(state, context({ activeMatchId: undefined }).controls)).toBe(true);
    expect(blocksMatching(state, context({ enabled: false }).controls)).toBe(false);
  });
  it('cancels a destructive action without making a request and rejects stale targets', () => {
    const write = vi.spyOn(sdkClient, 'switchHook');
    const close = vi.fn();
    const dialog = (session: MatchingSession) => (
      <MatchingContext.Provider value={session}>
        <SwitchHookDialog target={target} onClose={close} onAccepted={vi.fn()} />
      </MatchingContext.Provider>
    );
    const { rerender } = render(dialog(reserved));
    fireEvent.click(screen.getByText('Delete archive'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(close).toHaveBeenCalledOnce();
    rerender(dialog(context()));
    expect(screen.queryByText('Delete and accept')).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
  it('uses a single switch to withdraw and keep without spending credit', async () => {
    const accept = vi.fn();
    vi.spyOn(StateApi, 'listArchives').mockResolvedValue({ archives: [] } as never);
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(null as never);
    const write = vi.spyOn(sdkClient, 'switchHook').mockResolvedValue({ matchId: 'next' } as never);
    render(
      <MatchingContext.Provider value={reserved}>
        <SwitchHookDialog target={target} onClose={vi.fn()} onAccepted={accept} />
      </MatchingContext.Provider>
    );
    fireEvent.click(screen.getByText('Withdraw and keep'));
    await waitFor(() => expect(accept).toHaveBeenCalledWith('next'));
    expect(write).toHaveBeenCalledWith({
      kind: 'USERNAME',
      requestId: 'r',
      currentId: 'archive',
      action: 'WITHDRAW_KEEP',
    });
    expect(write).toHaveBeenCalledOnce();
  });
});
