// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAppStore } from '../store/app-store';
import { NotificationsApi } from '../api/notifications';
import { ProfileApi } from '../api/profile';
import { toUserProfile } from '../lib/profile-model';
import { useProfileReviews } from '../hooks/use-profile-reviews';

const first = { id: '1', body: 'Photo 2, Bio', userId: 'me' };
const second = { id: '2', body: 'Voice note', userId: 'me' };
const profile = { chat: { userId: 'me', moderationStatus: 'APPROVED' } };
const user = toUserProfile(profile);

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState({ currentUser: user });
  vi.spyOn(ProfileApi, 'getMine').mockResolvedValue(profile);
  vi.spyOn(NotificationsApi, 'profileNotices').mockResolvedValue([]);
  vi.spyOn(NotificationsApi, 'acknowledgeProfileNotice').mockResolvedValue();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  useAppStore.setState({ currentUser: null });
});

it('groups missed decisions once, filters by owner and acknowledges only the visible ids', async () => {
  vi.mocked(NotificationsApi.profileNotices).mockResolvedValueOnce([first, first, { ...second, userId: 'other' }]);
  const { result, unmount } = renderHook(() => useProfileReviews(user, true));
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(result.current.notices).toEqual([first]);
  vi.mocked(NotificationsApi.profileNotices).mockResolvedValueOnce([second]);
  act(() => { result.current.review(true); result.current.acknowledge(); });
  expect(NotificationsApi.acknowledgeProfileNotice).toHaveBeenCalledExactlyOnceWith('1');
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(result.current.notices).toEqual([second]);
  vi.mocked(NotificationsApi.profileNotices).mockResolvedValueOnce([first, second]);
  act(() => result.current.review(true));
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(result.current.notices).toEqual([second]);
  unmount();
});

it('refreshes silently for retained photos and bounds follow-up reads while review is pending', async () => {
  const { result, unmount } = renderHook(() => useProfileReviews({ ...user, moderationStatus: 'PENDING_MEDIA' }, true));
  await act(() => vi.advanceTimersByTimeAsync(120000));
  expect(ProfileApi.getMine).toHaveBeenCalledTimes(2);
  act(() => { result.current.review(false); result.current.review(false); });
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(ProfileApi.getMine).toHaveBeenCalledTimes(3);
  expect(NotificationsApi.profileNotices).toHaveBeenCalledTimes(1);
  expect(result.current.notices).toEqual([]);
  unmount();
});
