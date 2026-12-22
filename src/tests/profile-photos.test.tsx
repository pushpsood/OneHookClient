// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ProfileApi } from '../api/profile';
import { ownerModeration, toUserProfile } from '../lib/profile-model';
import { avatarVerdict, canDeletePhoto, canUsePhoto, uploadGalleryPhoto, finishPhotoChange, gallery, promotePhoto, saveWithFaceCheck, withSavedGallery } from '../features/profile/profile-photos';
import { ProfileView } from '../features/profile/ProfileView';
import { useAppStore } from '../store/app-store';
import { ToastProvider } from '../components/common/Toast';
import type { MyProfileResponse } from '../types';

vi.mock('../api/sdk-client', () => ({ sdkClient: {} }));
vi.mock('../components/profile/PhotoStatsBadge', () => ({ PhotoStatsBadge: () => null, useMyPhotoStats: () => ({}) }));
vi.mock('../components/common/MediaImage', () => ({ MediaImage: ({ alt }: { alt: string }) => <img alt={alt} /> }));

const old = 'media/me/chat/old.jpg';
const chosen = 'media/me/matching/chosen.jpg';
const other = 'media/me/matching/other.jpg';
const fourth = 'media/me/matching/fourth.jpg';
const pending = 'pending/me/chat/new.jpg';
const saved = 'media/me/chat/new.jpg';
const previous = 'pending/me/matching/old-copy.jpg';
const retained = 'media/me/matching/old-copy.jpg';
const profile = (current = 'REJECTED', candidate = 'APPROVED'): MyProfileResponse => ({
  chat: { userId: 'me', avatarKey: old, displayName: 'Ava', fieldModerationStatus: { [old]: current } },
  matching: {
    userId: 'me', status: 'ACTIVE', verified: true, moderationStatus: 'APPROVED',
    fieldModerationStatus: { [old]: 'APPROVED', [chosen]: candidate, [other]: 'PENDING' },
    pictures: [old, chosen, other, fourth],
    pictureTransforms: { [old]: 'old-crop', [chosen]: 'chosen-crop', [other]: 'other-crop' },
  },
});
const me = () => toUserProfile(profile());
const yes = async () => true;
const active = () => {};

beforeEach(() => {
  vi.spyOn(ProfileApi, 'getMine').mockResolvedValue(profile());
  vi.spyOn(ProfileApi, 'getDownloadUrl').mockResolvedValue({ downloadUrl: 'https://media.invalid/object', expiresInSeconds: 60 });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['test'], { type: 'image/png' }) }));
  vi.spyOn(ProfileApi, 'uploadMedia').mockImplementation(async (_, purpose) => purpose === 'CHAT' ? pending : previous);
  vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({ status: 'OK', $metadata: {} });
  vi.spyOn(ProfileApi, 'upsertMatching').mockResolvedValue({ status: 'ACTIVE', lastEditedAt: 1 });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState({ currentUser: null });
});

describe('Gallery replacement', () => {
  it('shows every spare slot and identifies a rejected photo without losing its review state', () => {
    const user = me();
    useAppStore.setState({ currentUser: user });
    const view = render(<MemoryRouter><ToastProvider><ProfileView user={user} /></ToastProvider></MemoryRouter>);
    expect(view.getAllByRole('button', { name: /Add photo, slot/ })).toHaveLength(2);
    expect(view.getByText('Needs changes')).toBeTruthy();
    expect(view.getByText('Not approved')).toBeTruthy();
  });

  it('ignores obsolete verdicts while combining current pending changes and failures', () => {
    const user = toUserProfile(profile('APPROVED'));
    user.fieldModerationStatus = { ...user.fieldModerationStatus, removed: 'REJECTED', 'prompt:0': 'REJECTED' };
    expect(ownerModeration(user)).toBe('PENDING_REVIEW');
    user.fieldModerationStatus[other] = 'APPROVED';
    expect(ownerModeration(user)).toBe('APPROVED');
    user.fieldModerationStatus.bio = 'REJECTED';
    expect(ownerModeration(user)).toBe('APPROVED');
    user.fieldModerationStatus[user.avatarKey!] = 'AI_GENERATED_IMAGE';
    expect(ownerModeration(user, true)).toBe('REJECTED');
  });

  it('uses the candidate’s own verdict for every current verdict, face state and slot', () => {
    const states = ['', 'PENDING', 'PENDING_REVIEW', 'REJECTED', 'AI_GENERATED_IMAGE', 'APPROVED', 'approved', 'UNKNOWN'];
    for (const current of states) for (const candidate of states) for (const verified of [true, false]) {
      const user = { ...toUserProfile(profile(current, candidate)), verified };
      expect(avatarVerdict(user)).toBe(current);
      expect(canUsePhoto(user, chosen)).toBe(candidate.toUpperCase() === 'APPROVED');
      expect(canUsePhoto(user, old)).toBe(false);
      expect(canUsePhoto(user, 'missing')).toBe(false);
    }
    for (let slot = 1; slot < 6; slot++) {
      const pictures = [old, 'one', 'two', 'three', 'four', 'five'];
      pictures[slot] = chosen;
      expect(canUsePhoto({ ...me(), pictures }, chosen)).toBe(true);
    }
    const clip = 'clip.MOV';
    expect(canUsePhoto({ ...me(), pictures: [old, clip], fieldModerationStatus: { [clip]: 'APPROVED' } }, clip)).toBe(false);
    expect(gallery({ ...me(), pictures: [chosen, old, chosen, other] })).toEqual([old, chosen, other]);
  });

  it.each(['REJECTED', 'AI_GENERATED_IMAGE'])('updates the actual avatar and moves the crop once from %s', async current => {
    const data = profile(current);
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    const preserve = !['REJECTED', 'AI_GENERATED_IMAGE'].includes(current);
    const confirm = vi.fn(yes);
    const result = await promotePhoto(toUserProfile(data), chosen, confirm, active);
    expect(confirm).toHaveBeenCalledWith(preserve ? 'swap' : 'replace');
    expect(ProfileApi.uploadMedia).toHaveBeenCalledTimes(preserve ? 2 : 1);
    expect(ProfileApi.uploadMedia).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/png' }), 'CHAT');
    expect(ProfileApi.upsertChat).toHaveBeenCalledWith({ avatarKey: pending });
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith({
      pictures: preserve ? [previous, other, fourth] : [other, fourth],
      pictureTransforms: { [saved]: 'chosen-crop', [other]: 'other-crop', ...(preserve && { [previous]: 'old-crop' }) },
    });
    expect(result?.user.avatarKey).toBe(saved);
    expect(result?.user.pictures).toEqual(preserve ? [saved, retained, other, fourth] : [saved, other, fourth]);
    if (preserve) {
      expect(result?.user.pictureTransforms?.[retained]).toBe('old-crop');
      expect(result?.user.fieldModerationStatus?.[retained]).toBe('PENDING');
    }
    expect(result?.user.verified).toBe(false);
    expect(avatarVerdict(result!.user)).toBe('PENDING');
    expect(result?.user.fieldModerationStatus?.[old]).toBeUndefined();
  });

  it('makes a matching-only first-picture write without a chat upload when there is no avatar', async () => {
    const data = profile();
    data.chat!.avatarKey = undefined;
    data.matching!.pictures = [other, chosen];
    const persisted = profile('PENDING');
    persisted.chat!.avatarKey = saved;
    persisted.matching!.pictures = [saved, other];
    vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(data).mockResolvedValueOnce(persisted);
    const result = await promotePhoto(toUserProfile(data), chosen, yes, active);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith({ pictures: [chosen, other] });
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
    expect(ProfileApi.uploadMedia).not.toHaveBeenCalled();
    expect(result?.user.avatarKey).toBe(saved);
  });

  it('rejects missing, stale, withdrawn and cross-account photos before uploading', async () => {
    for (const stale of [profile('REJECTED', 'PENDING'), profile('REJECTED', 'REJECTED'), profile('REJECTED', 'AI_GENERATED_IMAGE'),
      { ...profile(), chat: { ...profile().chat, avatarKey: 'changed' } }, { ...profile(), chat: { userId: 'other' } },
      { ...profile(), matching: { ...profile().matching, userId: 'other' } },
      { ...profile(), matching: { ...profile().matching, pictures: [old, other] } }]) {
      vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(stale as MyProfileResponse);
      await expect(promotePhoto(me(), chosen, yes, active)).rejects.toThrow();
    }
    expect(ProfileApi.getDownloadUrl).not.toHaveBeenCalled();
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
  });

  it('keeps the gallery intact on cancellation or download, upload and face check failures', async () => {
    expect(await promotePhoto(me(), chosen, async () => false, active)).toBeNull();
    expect(ProfileApi.getMine).not.toHaveBeenCalled();
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response);
    await expect(promotePhoto(me(), chosen, yes, active)).rejects.toThrow();
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, blob: async () => new Blob(['error'], { type: 'text/html' }) } as Response);
    await expect(promotePhoto(me(), chosen, yes, active)).rejects.toThrow();
    expect(ProfileApi.uploadMedia).not.toHaveBeenCalled();
    vi.mocked(ProfileApi.uploadMedia).mockRejectedValueOnce(new Error('Upload failed'));
    await expect(promotePhoto(me(), chosen, yes, active)).rejects.toThrow();
    for (const code of ['FACE_CHECK_LIMIT', 'FACE_CHECK_UNAVAILABLE', 'MATCHING_ERASING']) {
      vi.mocked(ProfileApi.upsertChat).mockRejectedValueOnce({ code });
      await expect(promotePhoto(me(), chosen, yes, active)).rejects.toEqual({ code });
    }
    vi.mocked(ProfileApi.upsertChat).mockRejectedValueOnce({ code: 'AVATAR_FACE_MISMATCH' });
    expect(await promotePhoto(me(), chosen, async reason => reason === 'replace', active)).toBeNull();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('requires explicit opt-in for an unverified photo and reuses the same upload', async () => {
    vi.mocked(ProfileApi.upsertChat).mockRejectedValueOnce({ code: 'AVATAR_FACE_MISMATCH' });
    const confirm = vi.fn(yes);
    await promotePhoto(me(), chosen, confirm, active);
    expect(confirm.mock.calls).toEqual([['replace'], ['mismatch']]);
    expect(ProfileApi.uploadMedia).toHaveBeenCalledTimes(1);
    expect(ProfileApi.upsertChat).toHaveBeenLastCalledWith({ avatarKey: pending, keepUnverified: true });
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    const write = vi.fn().mockRejectedValueOnce({ code: 'AVATAR_FACE_MISMATCH' }).mockResolvedValueOnce({});
    await saveWithFaceCheck(write, yes);
    expect(write.mock.calls).toEqual([[false], [true]]);
  });

  it('can retry just the gallery after the avatar was committed', async () => {
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce(new Error('Offline'));
    const result = await promotePhoto(me(), chosen, yes, active);
    expect(result?.user.pictures).toEqual([saved, other, fourth]);
    expect(result?.unfinished?.source).toBe(chosen);
    expect(result?.user.avatarKey).toBe(saved);
    const changed = profile();
    changed.chat!.avatarKey = saved;
    changed.matching!.pictures = [saved, chosen, fourth, 'new-photo'];
    vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(changed);
    const finished = await finishPhotoChange(result!.user, result!.unfinished!, active);
    expect(finished.pictures).toEqual([saved, fourth, 'new-photo']);
    expect(ProfileApi.upsertChat).toHaveBeenCalledTimes(1);
    expect(ProfileApi.uploadMedia).toHaveBeenCalledTimes(1);
    await expect(finishPhotoChange(result!.user, result!.unfinished!, active)).rejects.toThrow();
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(2);
  });

  it.each(['APPROVED', 'PENDING', 'UNDER_REVIEW', 'PENDING_REVIEW', ''])('swaps in one server transaction from %s', async current => {
    const data = profile(current);
    for (let slot = 1; slot < 6; slot++) {
      const pictures = [old, other, fourth, '5', '6'];
      pictures.splice(slot, 0, chosen);
      data.matching!.pictures = pictures;
      const persisted = profile('PENDING');
      persisted.chat!.avatarKey = saved;
      persisted.matching!.pictures = pictures.map(p => p === chosen ? retained : p === old ? saved : p);
      persisted.matching!.pictureTransforms = { [saved]: 'chosen-crop', [retained]: 'old-crop' };
      vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(data).mockResolvedValueOnce(persisted);
      const result = await promotePhoto(toUserProfile(data), chosen, yes, active);
      expect(ProfileApi.upsertChat).toHaveBeenLastCalledWith({ promotePictureKey: chosen, expectedAvatarKey: old });
      expect(result?.user.avatarKey).toBe(saved);
      expect(result?.user.pictures?.[slot]).toBe(retained);
      expect(result?.user.pictureTransforms?.[retained]).toBe('old-crop');
      expect(result?.user.pictureTransforms?.[saved]).toBe('chosen-crop');
    }
    expect(ProfileApi.upsertChat).toHaveBeenCalledTimes(5);
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    expect(ProfileApi.uploadMedia).not.toHaveBeenCalled();
    expect(ProfileApi.getDownloadUrl).not.toHaveBeenCalled();
  });

  it('aborts if the verdict changes or a server copy fails', async () => {
    const data = profile('PENDING');
    const user = toUserProfile(data);
    await expect(promotePhoto(user, chosen, yes, active)).rejects.toThrow();
    vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(data);
    vi.mocked(ProfileApi.upsertChat).mockRejectedValueOnce(new Error('Cannot copy'));
    await expect(promotePhoto(user, chosen, yes, active)).rejects.toThrow('Cannot copy');
    expect(ProfileApi.uploadMedia).not.toHaveBeenCalled();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('marks the first matching upload as the avatar immediately and keeps the crop', () => {
    const initial = { ...me(), avatarKey: undefined };
    const updated = withSavedGallery(initial, [chosen, 'pending/me/matching/another.jpg']);
    expect(updated.avatarKey).toBe('media/me/chat/chosen.jpg');
    expect(updated.pictures).toEqual([updated.avatarKey, 'media/me/matching/another.jpg']);
    expect(updated.pictureTransforms?.[updated.avatarKey!]).toBe('chosen-crop');
    expect(avatarVerdict(updated)).toBe('PENDING');
  });

  it.each(['APPROVED', 'PENDING', 'REJECTED', 'AI_GENERATED_IMAGE'])('adds a fourth unless a photo failed review (%s)', async status => {
    const data = profile('APPROVED', status);
    data.matching!.pictures = [old, chosen, other];
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    const user = toUserProfile(data);
    expect(canDeletePhoto(user, chosen)).toBe(false);
    const result = await uploadGalleryPhoto(user, new File(['img'], 'image.jpg'), yes, active);
    const failed = ['REJECTED', 'AI_GENERATED_IMAGE'].includes(status);
    expect(result?.pictures).toEqual(failed ? [old, retained, other] : [old, chosen, other, retained]);
    expect(canDeletePhoto(result!, retained)).toBe(!failed);
    expect(canDeletePhoto(result!, old)).toBe(false);
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
  });

  it('can fill a rejected main even on a full gallery without appending another picture', async () => {
    const data = profile();
    data.matching!.pictures = [old, chosen, other, fourth, '5', '6'];
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    const result = await uploadGalleryPhoto(toUserProfile(data), new File(['img'], 'image.jpg'), yes, active);
    expect(result?.pictures).toEqual([saved, chosen, other, fourth, '5', '6']);
    expect(ProfileApi.upsertChat).toHaveBeenCalledWith({ avatarKey: pending });
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('protects the three-photo minimum before committing a rejected main replacement', async () => {
    const data = profile();
    data.matching!.pictures = [old, chosen, other];
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    const user = toUserProfile(data);
    await expect(promotePhoto(user, chosen, yes, active)).rejects.toThrow('at least three');
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
    const result = await promotePhoto(user, chosen, yes, active, () => new File(['img'], 'new.jpg'));
    expect(result?.user.pictures).toEqual([saved, retained, other]);
    expect(result?.user.pictureTransforms?.[retained]).toBeUndefined();
  });

  it('accepts a drag from the picture itself and preserves the main slot', async () => {
    const user = toUserProfile(profile('APPROVED'));
    useAppStore.setState({ currentUser: user });
    const view = render(<MemoryRouter><ToastProvider><ProfileView user={user} /></ToastProvider></MemoryRouter>);
    const image = view.getByLabelText('View photo 4 full screen');
    const target = view.getByLabelText('View photo 2 full screen');
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    fireEvent.dragStart(image, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    fireEvent.dragEnd(image, { dataTransfer });
    await waitFor(() => expect(useAppStore.getState().currentUser?.pictures).toEqual([old, fourth, chosen, other]));
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
  });

  it('reorders gallery slots from the handle and saves the exact order', async () => {
    const user = toUserProfile(profile('APPROVED'));
    useAppStore.setState({ currentUser: user });
    const view = render(<MemoryRouter><ToastProvider><ProfileView user={user} /></ToastProvider></MemoryRouter>);
    fireEvent.keyDown(view.getByLabelText('Move photo 3'), { key: 'ArrowLeft' });
    await waitFor(() => expect(useAppStore.getState().currentUser?.pictures).toEqual([old, other, chosen, fourth]));
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith({ pictures: [old, other, chosen, fourth] });
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
  });

  it('shows only approved choices, protects slot zero, and changes both profile views on confirm', async () => {
    useAppStore.setState({ currentUser: me() });
    function Profile() {
      const user = useAppStore(state => state.currentUser)!;
      return <ProfileView user={user} />;
    }
    const view = render(<MemoryRouter><ToastProvider><Profile /></ToastProvider></MemoryRouter>);
    expect(view.getByText('Choose approved photo')).toBeTruthy();
    expect(view.queryByLabelText('Remove photo 1')).toBeNull();
    expect(view.queryByLabelText('Set photo 3 as profile picture')).toBeNull();
    const setMain = view.getByLabelText('Set photo 2 as profile picture');
    const viewport = view.getByLabelText('View photo 2 full screen').parentElement!;
    expect(viewport.classList.contains('aspect-square')).toBe(true);
    expect(viewport.classList.contains('overflow-hidden')).toBe(true);
    expect(viewport.contains(setMain)).toBe(false);
    expect(viewport.parentElement!.contains(setMain)).toBe(true);
    fireEvent.click(setMain);
    expect(view.getByAltText('New main photo')).toBeTruthy();
    fireEvent.click(view.getByText('Use photo'));
    await waitFor(() => expect(useAppStore.getState().currentUser?.avatarKey).toBe(saved));
    expect(view.queryByText('Choose approved photo')).toBeNull();
    expect(view.queryByLabelText('View photo 4 full screen')).toBeNull();
  });
});
