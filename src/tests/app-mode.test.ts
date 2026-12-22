import { describe, it, expect } from 'vitest';
import { SubscriptionTier } from '../types';
import {
  appTabsFor,
  canDiscover,
  defaultTabFor,
  dropHookPartners,
  freeSlots,
  hasDiscoveryAccess,
  isMatchingOn,
  resolveTab,
  showsMatchingTab,
} from '../lib/app-mode';

const mode = (
  status: 'OFF' | 'ON' | 'ERASING',
  subscriptionTier: SubscriptionTier = SubscriptionTier.INFINITY
) => ({
  matching: { status, generation: 1 },
  subscriptionTier,
});

describe('shell by matching mode & tier (Infinity-only matching/discovery on web)', () => {
  it('an Infinity chat-only member (OFF) gets Matching intro, Chat, Profile and Settings, and opens on Chat', () => {
    expect(appTabsFor(mode('OFF'))).toEqual(['MATCHING_INTRO', 'MATCHES', 'PROFILE', 'SETTINGS']);
    expect(defaultTabFor(mode('OFF'))).toBe('MATCHES');
  });

  it('ERASING keeps the Matching intro tab for Infinity (Turn on is disabled there until erasing ends)', () => {
    expect(appTabsFor(mode('ERASING'))).toEqual(['MATCHING_INTRO', 'MATCHES', 'PROFILE', 'SETTINGS']);
    expect(defaultTabFor(mode('ERASING'))).toBe('MATCHES');
  });

  it('the Matching intro tab disappears once matching is ON for Infinity', () => {
    expect(appTabsFor(mode('ON'))).not.toContain('MATCHING_INTRO');
    expect(resolveTab('MATCHING_INTRO', mode('ON'))).toBe('DISCOVERY');
    expect(resolveTab('MATCHING_INTRO', mode('OFF'))).toBe('MATCHING_INTRO');
  });

  it('ERASING is chat-only too: nothing that calls /matching/* may mount', () => {
    expect(appTabsFor(mode('ERASING'))).not.toContain('DISCOVERY');
    expect(appTabsFor(mode('ERASING'))).not.toContain('LIKES');
    expect(isMatchingOn(mode('ERASING'))).toBe(false);
  });

  it('matching ON adds Discover and Likes, and opens on Discover for Infinity only', () => {
    expect(appTabsFor(mode('ON'))).toEqual(['DISCOVERY', 'LIKES', 'MATCHES', 'PROFILE', 'SETTINGS']);
    expect(defaultTabFor(mode('ON'))).toBe('DISCOVERY');
  });

  it('MUST and SUPER users get Discovery as a sneak-peek tab without live discovery access (Likes remains visible)', () => {
    for (const tier of [SubscriptionTier.MUST, SubscriptionTier.SUPER]) {
      expect(hasDiscoveryAccess({ subscriptionTier: tier })).toBe(false);
      expect(appTabsFor(mode('ON', tier))).toEqual(['DISCOVERY', 'LIKES', 'MATCHES', 'PROFILE', 'SETTINGS']);
      expect(defaultTabFor(mode('ON', tier))).toBe('MATCHES');
      expect(resolveTab('DISCOVERY', mode('ON', tier))).toBe('DISCOVERY');
      expect(appTabsFor(mode('OFF', tier))).toEqual(['DISCOVERY', 'MATCHES', 'PROFILE', 'SETTINGS']);
      expect(showsMatchingTab(mode('OFF', tier))).toBe(false);
    }
    expect(hasDiscoveryAccess({ subscriptionTier: SubscriptionTier.INFINITY })).toBe(true);
  });

  it('an unknown state fails closed to the chat-only shell without Discovery', () => {
    expect(appTabsFor(null)).toEqual(['MATCHES', 'PROFILE', 'SETTINGS']);
    expect(isMatchingOn(undefined)).toBe(false);
  });

  it('a hidden Matching tab leaves Chat, Profile and Settings (OFF and ERASING)', () => {
    const hidden = (status: 'OFF' | 'ERASING') => ({ ...mode(status), matchingTabHidden: true });
    expect(appTabsFor(hidden('OFF'))).toEqual(['MATCHES', 'PROFILE', 'SETTINGS']);
    expect(appTabsFor(hidden('ERASING'))).toEqual(['MATCHES', 'PROFILE', 'SETTINGS']);
    expect(defaultTabFor(hidden('OFF'))).toBe('MATCHES');
    expect(showsMatchingTab(hidden('OFF'))).toBe(false);
    // Explicitly false or absent: shown.
    expect(appTabsFor({ ...mode('OFF'), matchingTabHidden: false })).toContain('MATCHING_INTRO');
    expect(showsMatchingTab(mode('OFF'))).toBe(true);
  });

  it('hiding the tab while it is selected moves to Chat; showing it again keeps the current tab', () => {
    expect(resolveTab('MATCHING_INTRO', { ...mode('OFF'), matchingTabHidden: true })).toBe('MATCHES');
    expect(resolveTab('PROFILE', { ...mode('OFF'), matchingTabHidden: true })).toBe('PROFILE');
    expect(resolveTab('SETTINGS', { ...mode('OFF'), matchingTabHidden: false })).toBe('SETTINGS');
  });

  it('the hidden flag has no effect while matching is ON', () => {
    const on = { ...mode('ON'), matchingTabHidden: true };
    expect(appTabsFor(on)).toEqual(['DISCOVERY', 'LIKES', 'MATCHES', 'PROFILE', 'SETTINGS']);
    expect(defaultTabFor(on)).toBe('DISCOVERY');
    expect(showsMatchingTab(on)).toBe(false);
    expect(showsMatchingTab({ ...mode('ON'), matchingTabHidden: false })).toBe(false);
  });

  it('leaves a tab the shell no longer has when matching turns off', () => {
    expect(resolveTab('DISCOVERY', mode('OFF'))).toBe('MATCHES');
    expect(resolveTab('LIKES', mode('ERASING'))).toBe('MATCHES');
    expect(resolveTab('SETTINGS', mode('OFF'))).toBe('SETTINGS');
    expect(resolveTab('LIKES', mode('ON'))).toBe('LIKES');
  });
});

describe('canDiscover', () => {
  const s = (
    status: 'OFF' | 'ON' | 'ERASING',
    discoveryPaused = false,
    selectionRequired = false,
    subscriptionTier: SubscriptionTier = SubscriptionTier.INFINITY
  ) => ({
    ...mode(status, subscriptionTier),
    discoveryPaused,
    selectionRequired,
  });

  it('needs matching ON, Infinity tier, a free slot and no pending downgrade choice', () => {
    expect(canDiscover(s('ON'))).toBe(true);
    expect(canDiscover(s('ON', false, false, SubscriptionTier.MUST))).toBe(false);
    expect(canDiscover(s('ON', false, false, SubscriptionTier.SUPER))).toBe(false);
    expect(canDiscover(s('ON', true))).toBe(false);
    expect(canDiscover(s('ON', false, true))).toBe(false);
    expect(canDiscover(s('OFF'))).toBe(false);
    expect(canDiscover(s('ERASING'))).toBe(false);
    expect(canDiscover(null)).toBe(false);
  });
});

describe('dropHookPartners (R20, E33)', () => {
  const cards = [{ userId: 'a' }, { userId: 'partner' }, { id: 'c' }];

  it('removes the member’s own hook partners from a deck', () => {
    expect(dropHookPartners(cards, [{ peerId: 'partner' }])).toEqual([{ userId: 'a' }, { id: 'c' }]);
  });

  it('matches by id when a card has no userId', () => {
    expect(dropHookPartners(cards, [{ peerId: 'c' }])).toEqual([{ userId: 'a' }, { userId: 'partner' }]);
  });

  it('leaves the deck alone without hooks, and never mutates its input', () => {
    const out = dropHookPartners(cards, []);
    expect(out).toEqual(cards);
    expect(out).not.toBe(cards);
    expect(dropHookPartners(cards, undefined)).toEqual(cards);
  });
});

describe('freeSlots', () => {
  it('ignores legacy bonus capacity and never goes negative', () => {
    expect(freeSlots({ activeConnections: 1, effectiveCapacity: 3 })).toBe(0);
    expect(freeSlots({ activeConnections: 0, effectiveCapacity: 3 })).toBe(1);
    expect(freeSlots({ activeConnections: 3, effectiveCapacity: 1 })).toBe(0);
    expect(freeSlots(null)).toBe(0);
  });
});
