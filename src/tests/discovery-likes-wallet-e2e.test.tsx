// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { TopBar } from '../app/TopBar';
import { LikesYouView } from '../features/discovery/LikesYouView';
import { ToastProvider } from '../components/common/Toast';
import { CommentComposer } from '../features/discovery/CommentComposer';
import { useDiscoveryDeck } from '../features/discovery/use-discovery-deck';
import { DiscoveryView } from '../features/discovery/DiscoveryView';
import { LikesCompareDialog } from '../features/discovery/LikesCompareDialog';
import { BoostHeaderPill } from '../features/discovery/DiscoveryHeader';
import { WalletSheet } from '../features/discovery/WalletDialogs';
import { MatchingApi } from '../api/matching';
import { StateApi } from '../api/state';
import { useAppStore } from '../store/app-store';
import { useArchiveStore, useWalletStore } from '../store/archive-store';
import {
  MatchingMode,
  SubscriptionTier,
  UserState,
  WalletProductKind,
  type DiscoveryCandidate,
  type MatchingProfile,
  type UserProfile,
  type UserStateSnapshot,
} from '../types';

beforeAll(() => {
  if (typeof window !== 'undefined' && typeof window.localStorage?.setItem !== 'function') {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i: number) => Array.from(mem.keys())[i] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  }
  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open');
      };
    }
  }
});

function wrap(node: ReactNode) {
  return (
    <MemoryRouter>
      <ToastProvider>{node}</ToastProvider>
    </MemoryRouter>
  );
}

function makeState(over: Partial<UserStateSnapshot> = {}): UserStateSnapshot {
  return {
    userId: 'u1',
    state: UserState.AVAILABLE,
    activeConnections: 0,
    subscriptionTier: SubscriptionTier.INFINITY,
    effectiveCapacity: 1,
    selectionRequired: false,
    discoveryPaused: false,
    matching: { status: MatchingMode.ON, generation: 1 },
    matchingTabHidden: false,
    hooks: [],
    ...over,
  };
}

function makeUser(): UserProfile {
  return {
    id: 'u1',
    userId: 'u1',
    name: 'Asha',
    displayName: 'Asha',
    photos: [],
    age: 29,
    birthDetails: { date: '1996-05-10' },
    birthDateOnFile: true,
  };
}

const sampleCandidate: DiscoveryCandidate = {
  id: 'cand1',
  userId: 'cand1',
  name: 'Vikram',
  age: 31,
  bio: 'Builds wooden kayaks.',
  photos: ['https://example.com/p1.jpg'],
  interests: [],
  distanceKm: 5,
  score: 0.9,
  matchFinder: 'ONEHOOK_INTELLIGENCE',
  matchFinderLabel: 'OneHook Intelligence',
  reasoning: 'Shared love of outdoors.',
};

describe('Discovery, Likes & Wallet end-to-end flows', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useAppStore.setState({ userState: makeState(), currentUser: makeUser() });
    useArchiveStore.setState({ list: null, loading: false });
    useWalletStore.setState({ wallet: null, loading: false, boosting: false });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('passes a candidate in Discovery, restores via Undo, and leaves Likes to the app navigation', async () => {
    vi.spyOn(MatchingApi, 'rosesRemaining').mockResolvedValue({
      remaining: 2,
      limit: 3,
      resetsAt: new Date(0).toISOString(),
    });
    const pending = vi.spyOn(MatchingApi, 'pendingLikeCount');
    const onPass = vi.fn();
    function Deck() {
      const { candidate, recordDecision, undoPass } = useDiscoveryDeck([sampleCandidate]);
      return (
        <DiscoveryView
          candidate={candidate}
          onUndo={undoPass}
          loading={false}
          error={null}
          onRetry={() => {}}
          onPass={async (id) => {
            onPass(id);
            recordDecision(id, 'pass');
          }}
          onLike={vi.fn()}
        />
      );
    }
    render(wrap(<Deck />));

    expect(screen.getByText('Vikram')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Pass$/i }));
    });
    expect(onPass).toHaveBeenCalledWith('cand1');
    expect(screen.queryByText('Vikram')).toBeNull();

    // Paid subscriber restores the passed card via Undo
    fireEvent.click(screen.getByRole('button', { name: /Undo last pass/i }));
    expect(screen.getByText('Vikram')).toBeTruthy();

    expect(screen.queryByRole('tab', { name: /Likes/i })).toBeNull();
    expect(pending).not.toHaveBeenCalled();
  });

  it('shows both balances in the header, uses purchased roses after the daily quota, and preserves zero', async () => {
    const wallet = { boosts: 0, roses: 2, archives: 0, roseDailyLimit: 3, products: [] };
    vi.spyOn(StateApi, 'getWallet').mockResolvedValue(wallet);
    vi.spyOn(MatchingApi, 'rosesRemaining').mockResolvedValue({ remaining: 1, limit: 3 });
    const like = vi.fn().mockResolvedValue(undefined);
    render(wrap(<>
      <TopBar activeTab="DISCOVERY" onNavigateToDiscovery={vi.fn()} />
      <DiscoveryView candidate={sampleCandidate} loading={false} onRetry={vi.fn()} onPass={vi.fn()} onLike={like} />
    </>));
    const header = within(screen.getByRole('banner'));
    expect(await header.findByRole('button', { name: 'Roses (3)' })).toBeTruthy();
    expect(header.getByRole('button', { name: 'Boost (0)' })).toBeTruthy();
    expect(header.getByRole('button', { name: 'Discovery preferences' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Discover' }).classList.contains('sr-only')).toBe(true);
    const send = async (remaining: number) => {
      fireEvent.click(screen.getByRole('button', { name: `Send a rose, ${remaining} available` }));
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Where do you go kayaking?' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send Rose' })); });
    };
    await send(3);
    expect(await header.findByRole('button', { name: 'Roses (2)' })).toBeTruthy();
    vi.mocked(StateApi.getWallet).mockResolvedValue({ ...wallet, roses: 1 });
    await send(2);
    expect(await header.findByRole('button', { name: 'Roses (1)' })).toBeTruthy();
    expect(like).toHaveBeenCalledTimes(2);
  });

  it('keeps both inboxes reachable and shows each outgoing limit independently of received counts', async () => {
    vi.spyOn(MatchingApi, 'getReceivedLikes').mockResolvedValue({ likes: [], count: 0 });
    const requests = vi.fn();
    const archives = vi.fn();
    render(wrap(<LikesYouView onOpenRequests={requests} onOpenArchives={archives} />));
    await screen.findByLabelText('Sort likes');
    expect(screen.getAllByText('0/1 sent')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Hook requests, 0 received, 0 of 1 sent' }));
    fireEvent.click(screen.getByRole('button', { name: /Resume requests, 0 received, 0 of 1 sent/ }));
    expect(requests).toHaveBeenCalledTimes(1);
    expect(archives).toHaveBeenCalledTimes(1);
    act(() => useAppStore.setState({ userState: makeState({ pending: {
      hookRequestsIn: 3, hookRequestsOut: 0, archiveRequestsIn: 1, archiveRequestsOut: 2,
    } }) }));
    // Old snapshots with multiple outgoing rows still occupy just one slot.
    expect(screen.getByRole('button', { name: 'Hook requests, 3 received, 0 of 1 sent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resume requests, 1 received, 1 of 1 sent/ })).toBeTruthy();
    expect(screen.getByText('1/1 sent')).toBeTruthy();
    act(() => useAppStore.setState({ userState: makeState({ pending: {
      hookRequestsIn: 0, hookRequestsOut: 1, archiveRequestsIn: 2, archiveRequestsOut: 0,
    } }) }));
    expect(screen.getByRole('button', { name: 'Hook requests, 0 received, 1 of 1 sent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resume requests, 2 received, 0 of 1 sent/ })).toBeTruthy();
    expect(screen.getByText('1/1 sent')).toBeTruthy();
    expect(screen.getByText('0/1 sent')).toBeTruthy();
  });

  it.each([
    ['hook', 'Hook requests', /OneHook username/, /accept or decline/],
    ['resume', 'Resume requests', /person who archived/, /withdraw the request/],
  ] as const)('explains %s requests separately from opening the inbox', async (kind, title, intro, choice) => {
    vi.spyOn(MatchingApi, 'getReceivedLikes').mockResolvedValue({ likes: [], count: 0 });
    const requests = vi.fn();
    const archives = vi.fn();
    render(wrap(<LikesYouView onOpenRequests={requests} onOpenArchives={archives} />));
    await screen.findByLabelText('Sort likes');
    const info = screen.getByRole('button', { name: 'About ' + kind + ' requests' });
    expect(info.parentElement?.closest('button')).toBeNull();
    fireEvent.click(info);
    const dialog = screen.getByRole('dialog', { name: title });
    expect(within(dialog).getByText(intro)).toBeTruthy();
    expect(within(dialog).getByText(choice)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(info);
    expect(requests).not.toHaveBeenCalled();
    expect(archives).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: new RegExp('^' + title + ',') }));
    expect(kind === 'hook' ? requests : archives).toHaveBeenCalledTimes(1);
  });

  it('lets a subscriber move one comparison column without changing the other selections', () => {
    const reorder = vi.fn();
    const entries = ['Ada', 'Ria', 'Mira'].map(fromUserId => ({
      like: { fromUserId, likeTargetType: 'BIO', likeTargetRef: null, comment: null, createdAt: new Date(0).toISOString() },
    }));
    render(wrap(<LikesCompareDialog open entries={entries} tier={SubscriptionTier.SUPER}
      onClose={vi.fn()} onReorder={reorder} onRemove={vi.fn()} onInspect={vi.fn()} onUpgrade={vi.fn()} />));
    fireEvent.click(screen.getByRole('button', { name: 'Move Ada left' }));
    expect(reorder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Move Ria right' }));
    expect(reorder).toHaveBeenCalledWith(['Ada', 'Mira', 'Ria']);
  });

  it('enforces comment word rules by tier and compares likers by tier', async () => {
    const mustSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      wrap(
        <CommentComposer
          targetName="Riya"
          target={{ type: 'BIO', label: 'Bio' }}
          tier={SubscriptionTier.MUST}
          onSubmit={mustSubmit}
          onCancel={() => {}}
        />
      )
    );

    const textarea = screen.getByRole('textbox');
    const sendBtn = screen.getByRole('button', { name: /send/i });
    expect((sendBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(textarea, {
      target: { value: 'one two three four five six seven eight nine ten' },
    });
    expect((sendBtn as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(sendBtn);
    });
    expect(mustSubmit).toHaveBeenCalledWith('one two three four five six seven eight nine ten');

    cleanup();
    const superSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      wrap(
        <CommentComposer
          targetName="Riya"
          target={{ type: 'BIO', label: 'Bio' }}
          tier={SubscriptionTier.SUPER}
          onSubmit={superSubmit}
          onCancel={() => {}}
        />
      )
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /send without a comment/i }));
    });
    expect(superSubmit).toHaveBeenCalledWith('');

    cleanup();
    const onUpgrade = vi.fn();
    render(
      wrap(
        <LikesCompareDialog
          open
          onClose={() => {}}
          entries={[]}
          tier={SubscriptionTier.MUST}
          onRemove={() => {}}
          onInspect={() => {}}
          onUpgrade={onUpgrade}
        />
      )
    );
    fireEvent.click(screen.getByRole('button', { name: /Compare Super & Infinity/i }));
    expect(onUpgrade).toHaveBeenCalledTimes(1);

    cleanup();
    render(
      wrap(
        <LikesCompareDialog
          open
          onClose={() => {}}
          tier={SubscriptionTier.SUPER}
          entries={[
            {
              like: {
                fromUserId: 'p1',
                likeTargetType: 'BIO',
                likeTargetRef: null,
                comment: 'Loved your bio!',
                createdAt: new Date(1000).toISOString(),
                distanceKm: 4,
              },
              profile: { userId: 'p1', displayName: 'Kabir', age: 30, bio: 'Coffee roaster' } as MatchingProfile,
            },
          ]}
          onInspect={() => {}}
          onRemove={() => {}}
          onUpgrade={() => {}}
        />
      )
    );
    expect(screen.getByText(/Kabir/i)).toBeTruthy();
    expect(screen.getByText(/Coffee roaster/i)).toBeTruthy();
  });

  it('shows the combined rose balance and supports keyboard switching between wallet sections', async () => {
    vi.spyOn(StateApi, 'getWallet').mockResolvedValue({
      boosts: 3,
      roses: 2,
      archives: 1,
      roseDailyLimit: 3,
      products: [
        {
          productId: 'boost_1',
          kind: WalletProductKind.BOOST,
          quantity: 1,
          priceInr: 199,
          displayPrice: '₹199',
        },
      ],
    });
    vi.spyOn(MatchingApi, 'rosesRemaining').mockResolvedValue({
      remaining: 2,
      limit: 3,
      resetsAt: new Date(0).toISOString(),
    });
    useWalletStore.setState({
      wallet: { boosts: 3, roses: 2, archives: 1, roseDailyLimit: 3, products: [] },
      loading: false,
      boosting: false,
    });

    render(wrap(<BoostHeaderPill onOpen={() => {}} />));
    expect(screen.getByRole('button', { name: 'Boost (3)' })).toBeTruthy();

    cleanup();
    render(wrap(<WalletSheet open onClose={() => {}} initialSection="boosts" />));
    await waitFor(() => expect(StateApi.getWallet).toHaveBeenCalled());
    vi.spyOn(StateApi, 'listArchives').mockResolvedValue({
      archives: [],
      allowance: { planUsed: 3, planIncluded: 10, purchased: 1, includedLeft: 7, includedPerRefill: 10 },
    });
    const rosesTab = screen.getByRole('tab', { name: /roses/i });
    fireEvent.click(rosesTab);
    expect(rosesTab.getAttribute('aria-selected')).toBe('true');

    const panel = within(screen.getByRole('tabpanel', { name: 'Roses' }));
    expect(panel.getByText('Available roses')).toBeTruthy();
    expect(panel.getByText('4')).toBeTruthy();
    expect(panel.getByText('of 3')).toBeTruthy();
    expect(panel.getByText('Never expire')).toBeTruthy();
    fireEvent.keyDown(rosesTab, { key: 'ArrowLeft' });
    const boosts = screen.getByRole('tab', { name: 'Boosts', selected: true });
    expect(document.activeElement).toBe(boosts);
    expect(screen.getByRole('button', { name: 'Activate boost' })).toBeTruthy();
    expect(screen.getByText('₹199')).toBeTruthy();
    fireEvent.keyDown(boosts, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Archives', selected: true })).toBe(document.activeElement);
    expect(await screen.findByText('8')).toBeTruthy();
  });

  it('keeps an unknown daily allowance out of the rose total and retries without leaving Roses', async () => {
    vi.spyOn(StateApi, 'getWallet').mockResolvedValue({
      boosts: 1, roses: 5, archives: 0, roseDailyLimit: 3, products: [],
    });
    vi.spyOn(MatchingApi, 'rosesRemaining')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ remaining: 2, limit: 3 });
    render(wrap(<WalletSheet open initialSection="roses" onClose={vi.fn()} />));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.getByText('5')).toBeTruthy();
    fireEvent.click(retry);
    expect(await screen.findByText('7')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Roses', selected: true })).toBeTruthy();
  });
});
