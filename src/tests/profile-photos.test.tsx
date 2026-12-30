// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ProfileApi } from '../api/profile';
import { ownerModeration, toUserProfile } from '../lib/profile-model';
import { avatarVerdict, canDeletePhoto, canUsePhoto, uploadGalleryPhoto, gallery, promotePhoto, saveWithFaceCheck, withSavedGallery } from '../features/profile/profile-photos';
import { ProfileView } from '../features/profile/ProfileView';
import { useProfile } from '../hooks/use-api';
import { useAppStore } from '../store/app-store';
import { ToastProvider } from '../components/common/Toast';
import type { MyProfileResponse } from '../types';

vi.mock('../api/sdk-client', () => ({ sdkClient: {} }));
vi.mock('../components/profile/PhotoStatsBadge', () => ({ PhotoStatsBadge: () => null, useMyPhotoStats: () => ({}) }));
vi.mock('../components/common/MediaImage', () => ({ MediaImage: ({ alt }: { alt: string }) => <img alt={alt} /> }));

const old = 'media/me/chat/old.jpg';
const chosen = 'media/me/matching/chosen.jpg';
const promoted = 'media/me/chat/chosen.jpg';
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
  vi.spyOn(ProfileApi, 'upsertChat').mockImplementation(async () => {
    // A chat avatar write also advances the gallery revision. Model the follow-up owner read.
    const read = vi.mocked(ProfileApi.getMine);
    const data = await read.mock.results.at(-1)?.value;
    if (data?.matching) {
      const updated = structuredClone(data);
      updated.chat.avatarKey = saved;
      updated.chat.fieldModerationStatus = { [saved]: 'PENDING' };
      updated.matching.verified = false;
      updated.matching.pictures[0] = saved;
      delete updated.matching.fieldModerationStatus[old];
      delete updated.matching.pictureTransforms[old];
      read.mockResolvedValueOnce(updated);
    }
    return { status: 'OK', $metadata: {} };
  });
  vi.spyOn(ProfileApi, 'upsertMatching').mockImplementation(async input => {
    if (input.promotePicture) {
      const read = vi.mocked(ProfileApi.getMine);
      const data = structuredClone(await read.mock.results.at(-1)?.value);
      const preserve = !['REJECTED', 'AI_GENERATED_IMAGE'].includes(data.chat.fieldModerationStatus[old]);
      data.chat.avatarKey = promoted;
      data.chat.fieldModerationStatus = { [promoted]: 'APPROVED' };
      data.matching.pictures = [promoted, ...(preserve || input.pictures ? [retained] : []), ...data.matching.pictures.slice(2)];
      data.matching.pictureTransforms = { [promoted]: 'chosen-crop', ...(preserve && { [retained]: 'old-crop' }) };
      data.matching.fieldModerationStatus = { [other]: 'PENDING' };
      read.mockResolvedValueOnce(data);
    }
    return { status: 'ACTIVE', lastEditedAt: 1, editToken: 'draft@1' };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState({ currentUser: null });
});

describe('owner gallery reconciliation', () => {
  function editor(data: MyProfileResponse) {
    const user = toUserProfile(data);
    useAppStore.setState({ currentUser: user });
    return render(<MemoryRouter><ToastProvider><ProfileView user={user} /></ToastProvider></MemoryRouter>);
  }

  it.each([
    [old, ['media/me/chat/retired.jpg', chosen, other], /older photo cannot/],
    [undefined, [chosen, other, other], /three usable photos/],
    [old, ['media/elsewhere/matching/a', chosen, fourth], /older photo cannot/],
  ] as const)('A4 blocks invalid repairs for %s and %j', (avatar, stored, reason) => {
    const data = profile('APPROVED');
    data.chat!.avatarKey = avatar;
    data.matching!.pictures = [...stored];
    const view = editor(data);
    expect(view.queryByText('Save photo order')).toBeNull();
    expect(view.getByText(reason)).toBeTruthy();
    const handle = view.queryByLabelText('Move photo 3') ?? view.getByLabelText('Move photo 2');
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('A5 moves the crop to the canonical avatar even without a follow-up read', async () => {
    const data = profile('APPROVED');
    const alias = 'media/me/matching/old.jpg';
    data.matching!.pictures = [alias, chosen, fourth];
    data.matching!.pictureTransforms = { [alias]: 'crop', [fourth]: 'retained' };
    const view = editor(data);
    fireEvent.click(view.getByText('Save photo order'));
    await waitFor(() => expect(useAppStore.getState().currentUser?.pictures).toEqual([old, chosen, fourth]));
    expect(useAppStore.getState().currentUser?.pictureTransforms).toEqual({ [old]: 'crop', [fourth]: 'retained' });
  });

  it('A5 confirms first-photo creation and reflects the CHAT key and crop immediately', async () => {
    const data = profile('APPROVED');
    data.chat!.avatarKey = undefined;
    data.matching!.pictures = [chosen, other, fourth, fourth];
    data.matching!.pictureTransforms = { [chosen]: 'crop' };
    const view = editor(data);
    fireEvent.click(view.getByText('Review main photo and order'));
    fireEvent.click(await view.findByText('Cancel'));
    await waitFor(() => expect((view.getByText('Review main photo and order') as HTMLButtonElement).disabled).toBe(false));
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    fireEvent.click(view.getByText('Review main photo and order'));
    fireEvent.click(await view.findByText('Use photo'));
    await waitFor(() => expect(useAppStore.getState().currentUser).toMatchObject({
      avatarKey: promoted, pictures: [promoted, other, fourth], pictureTransforms: { [promoted]: 'crop' },
    }));
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
  });

  it.each(['repair', 'reorder'])('B3 leaves the form mounted during a %s refresh', async action => {
    function Container() {
      const { loading, refetch } = useProfile();
      const user = useAppStore(s => s.currentUser);
      if (loading || !user) return <div>Loading</div>;
      return <ProfileView user={user} onSaved={refetch} />;
    }
    const data = profile('APPROVED');
    Object.assign(data.matching!, { editToken: action === 'repair' ? 'original@1' : 'id@1' });
    data.matching!.bio = 'Before';
    if (action === 'repair') data.matching!.pictures = [old, chosen, other, other];
    let finish!: (result: MyProfileResponse) => void;
    vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(data).mockImplementationOnce(() => new Promise(done => { finish = done; }));
    vi.mocked(ProfileApi.upsertMatching).mockResolvedValueOnce({ status: 'ACTIVE', lastEditedAt: 2, editToken: 'id@2' });
    const view = render(<MemoryRouter><ToastProvider><Container /></ToastProvider></MemoryRouter>);
    fireEvent.change(await view.findByDisplayValue('Before'), { target: { value: 'Unsaved details' } });
    if (action === 'repair') fireEvent.click(view.getByText('Save photo order'));
    else fireEvent.keyDown(view.getByLabelText('Move photo 3'), { key: 'ArrowLeft' });
    await waitFor(() => expect(finish).toBeDefined());
    expect(view.getByDisplayValue('Unsaved details')).toBeTruthy();
    const refreshed = structuredClone(data);
    Object.assign(refreshed.matching!, { editToken: 'id@2' });
    refreshed.matching!.pictures = useAppStore.getState().currentUser!.pictures;
    await act(async () => finish(refreshed));
    expect(view.getByDisplayValue('Unsaved details')).toBeTruthy();
  });

  it('A5 retries a failed confirmation as a read without repeating the write', async () => {
    const data = profile('APPROVED');
    Object.assign(data.matching!, { editToken: 'order@1', pictures: [old, chosen, fourth, fourth] });
    const fresh = structuredClone(data);
    Object.assign(fresh.matching!, { editToken: 'order@2', pictures: [old, chosen, fourth],
      pictureTransforms: { [chosen]: 'v1:0.4,0.4,1.5' } });
    vi.mocked(ProfileApi.getMine).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(fresh);
    vi.mocked(ProfileApi.upsertMatching).mockResolvedValueOnce({ status: 'ACTIVE', lastEditedAt: 2, editToken: 'order@2' });
    function Editor() {
      const user = useAppStore(state => state.currentUser)!;
      return <ProfileView user={user} />;
    }
    useAppStore.setState({ currentUser: toUserProfile(data) });
    const view = render(<MemoryRouter><ToastProvider><Editor /></ToastProvider></MemoryRouter>);
    fireEvent.click(view.getByText('Save photo order'));
    const retry = await view.findByText('Refresh photos');
    await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(retry);
    await waitFor(() => expect(view.queryByText('Refresh photos')).toBeNull());
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().currentUser?.pictureTransforms).toEqual(fresh.matching!.pictureTransforms);
  });

  it('B4 drops a background owner read overtaken by another save', async () => {
    let finish!: (value: MyProfileResponse) => void;
    const initial = profile('APPROVED');
    Object.assign(initial.matching!, { editToken: 'old@2' });
    vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(initial)
      .mockImplementationOnce(() => new Promise(done => { finish = done; }));
    function Reader() {
      const { refetch, loading } = useProfile();
      return loading ? null : <button onClick={refetch}>Refresh</button>;
    }
    const view = render(<Reader />);
    fireEvent.click(await view.findByText('Refresh'));
    const replacement = { ...me(), editToken: 'replacement@1', bio: 'New draft' };
    act(() => useAppStore.setState({ currentUser: replacement }));
    await act(async () => finish(initial));
    expect(useAppStore.getState().currentUser).toEqual(replacement);
  });

  it('B4 never mixes the saved order of an expired draft with a replacement', async () => {
    const data = profile('APPROVED');
    Object.assign(data.matching!, { editToken: 'first@3' });
    data.matching!.pictures = [old, chosen, fourth, fourth];
    let finish!: (result: Awaited<ReturnType<typeof ProfileApi.upsertMatching>>) => void;
    vi.mocked(ProfileApi.upsertMatching).mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const view = editor(data);
    fireEvent.click(view.getByText('Save photo order'));
    const replacement = { ...me(), editToken: 'second@1', avatarKey: promoted, pictures: [promoted, other] };
    act(() => useAppStore.setState({ currentUser: replacement }));
    await act(async () => finish({ status: 'ACTIVE', lastEditedAt: 2, editToken: 'first@4' }));
    expect(useAppStore.getState().currentUser).toEqual(replacement);
  });
});

describe('Legacy galleries', () => {
  it('D4 keeps the original three approvals during an optimistic upload', async () => {
    const data = profile('APPROVED');
    data.matching!.pictures = [old, chosen, other];
    data.matching!.fieldModerationStatus = undefined;
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    const updated = await uploadGalleryPhoto(toUserProfile(data), new File(['img'], 'new.jpg'), yes, active);
    expect(updated!.moderationStatus).toBe('PENDING_MEDIA');
    expect(canDeletePhoto(updated!, chosen)).toBe(false);
    expect(canUsePhoto(updated!, chosen)).toBe(true);
    expect(canDeletePhoto(updated!, retained)).toBe(true);
  });

  it('D5 ignores a stale MATCHING rejection when CHAT has no verdict', () => {
    const data = profile();
    data.chat!.fieldModerationStatus = undefined;
    data.matching!.fieldModerationStatus = { [old]: 'REJECTED', [chosen]: 'PENDING', [other]: 'APPROVED', [fourth]: 'APPROVED' };
    expect(canDeletePhoto(toUserProfile(data), chosen)).toBe(true);
  });

  it('D6 excludes lowercase approval from deletion and promotion decisions', () => {
    const data = profile('APPROVED');
    data.matching!.fieldModerationStatus = { [chosen]: 'APPROVED', [other]: 'APPROVED', [fourth]: 'approved' };
    expect(canDeletePhoto(toUserProfile(data), chosen)).toBe(false);
    expect(canUsePhoto(toUserProfile(data), fourth)).toBe(false);
  });

  it.each([
    ['D7 missing avatar', [chosen, other, fourth], [old, chosen, other, fourth]],
    ['D8 duplicate path', [old, chosen, other, other], [old, chosen, other]],
  ] as const)('%s requires a conditional repair before promotion', async (_, stored, normalized) => {
    const data = profile('APPROVED');
    data.matching!.fieldModerationStatus = undefined;
    data.matching!.pictures = [...stored];
    const user = { ...toUserProfile(data), editToken: 'original@3' };
    useAppStore.setState({ currentUser: user });
    const view = render(<MemoryRouter><ToastProvider><ProfileView user={user} /></ToastProvider></MemoryRouter>);
    expect(view.queryByLabelText('Set photo 2 as profile picture')).toBeNull();
    expect(canUsePhoto(user, chosen)).toBe(false);
    fireEvent.click(view.getByText('Save photo order'));
    await waitFor(() => expect(useAppStore.getState().currentUser?.pictures).toEqual(normalized));
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith({ pictures: normalized, editToken: 'original@3' });
    expect(canUsePhoto(useAppStore.getState().currentUser!, chosen)).toBe(true);
  });

  it('R7 allows the original upload condition only for a single unchanged repair', async () => {
    const data = profile('APPROVED');
    const owner = { ...toUserProfile(data), editToken: 'legacy@3' };
    Object.assign(data.matching!, { editToken: 'assigned@4' });
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    const file = new File(['img'], 'new.jpg');
    await uploadGalleryPhoto(owner, file, yes, active);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith(expect.objectContaining({ editToken: 'legacy@3' }));
    Object.assign(data.matching!, { editToken: 'assigned@5' });
    await expect(uploadGalleryPhoto(owner, file, yes, active)).rejects.toThrow('Your photos changed');
    expect(ProfileApi.uploadMedia).toHaveBeenCalledTimes(1);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
  });

  it('R7 submits the original gallery condition once across an identity repair', async () => {
    const data = profile('APPROVED');
    const owner = { ...toUserProfile(data), editToken: 'legacy@3' };
    Object.assign(data.matching!, { editToken: 'assigned@4' });
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    await promotePhoto(owner, chosen, yes, active);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith({ editToken: 'legacy@3', promotePicture: chosen });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'CONFLICT' });
    await expect(promotePhoto(owner, chosen, yes, active)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(2);
    data.matching!.pictures = [old, chosen, fourth, other];
    await expect(promotePhoto(owner, chosen, yes, active)).rejects.toThrow('Photo no longer available');
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(2);
  });
});

describe('Gallery replacement', () => {
  it('R4 offers only swaps and deletions that leave distinct approved copies', () => {
    const alias = 'media/me/matching/old.jpg';
    const user = { ...toUserProfile(profile('APPROVED')), pictures: [old, chosen, other, alias] };
    expect(canUsePhoto(user, alias)).toBe(false);
    expect(canUsePhoto(user, chosen)).toBe(true);
    expect(canDeletePhoto(user, other)).toBe(false);
    expect(canUsePhoto({ ...user, pictures: [old, chosen, alias] }, chosen)).toBe(false);
    user.fieldModerationStatus![alias] = 'PENDING';
    expect(canUsePhoto(user, chosen)).toBe(false);
    expect(canDeletePhoto(user, alias)).toBe(true);
    user.fieldModerationStatus![alias] = 'APPROVED';
    delete user.fieldModerationStatus![old];
    expect(canUsePhoto(user, chosen)).toBe(false);
  });

  it('R6 counts only an explicit, settled CHAT approval toward the active minimum', () => {
    const data = profile('APPROVED');
    data.matching!.fieldModerationStatus![other] = 'APPROVED';
    const chat = data.chat!;
    expect(canDeletePhoto(toUserProfile(data), chosen)).toBe(true);
    chat.moderationStatus = 'PENDING_MEDIA';
    expect(canDeletePhoto(toUserProfile(data), chosen)).toBe(false);
    chat.moderationStatus = 'APPROVED';
    chat.fieldModerationStatus = { avatarKey: 'APPROVED' };
    // The merged MATCHING row still carries a stale approval under the avatar key.
    expect(toUserProfile(data).fieldModerationStatus?.[old]).toBeUndefined();
    expect(canDeletePhoto(toUserProfile(data), chosen)).toBe(false);
    chat.fieldModerationStatus = undefined;
    expect(canDeletePhoto(toUserProfile(data), chosen)).toBe(false);
  });

  it('R8 offers a legacy gallery promotion only for eligible media and matching review states', () => {
    const data = profile('APPROVED');
    data.matching!.fieldModerationStatus = undefined;
    expect(canUsePhoto(toUserProfile(data), chosen)).toBe(true);
    data.matching!.moderationStatus = undefined;
    data.chat!.moderationStatus = 'APPROVED';
    expect(canUsePhoto(toUserProfile(data), chosen)).toBe(false);
    data.matching!.moderationStatus = 'PENDING_TEXT';
    expect(canUsePhoto(toUserProfile(data), chosen)).toBe(true);
    data.matching!.moderationStatus = 'PENDING_MEDIA';
    expect(canUsePhoto(toUserProfile(data), chosen)).toBe(false);
    data.matching!.moderationStatus = 'APPROVED';
    data.chat!.fieldModerationStatus = { [chosen]: 'APPROVED' };
    data.matching!.fieldModerationStatus = { [chosen]: 'REJECTED' };
    expect(canUsePhoto(toUserProfile(data), chosen)).toBe(false);
    const user = toUserProfile(data);
    for (const key of [pending, 'media/someone/matching/a.jpg', 'media/me/matching/old.jpg']) {
      expect(canUsePhoto({ ...user, pictures: [old, key] }, key)).toBe(false);
    }
  });

  it('protects the third approved picture while a replacement is pending', () => {
    const user = toUserProfile(profile('APPROVED'));
    expect(canDeletePhoto(user, chosen)).toBe(false);
    expect(canDeletePhoto(user, other)).toBe(true);
    user.fieldModerationStatus![other] = 'APPROVED';
    expect(canDeletePhoto(user, chosen)).toBe(true);
  });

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
      expect(canUsePhoto(user, chosen)).toBe(candidate === 'APPROVED');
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

  it.each(['REJECTED', 'AI_GENERATED_IMAGE', 'APPROVED', 'PENDING', 'PENDING_REVIEW', 'UNDER_REVIEW', ''])('updates the actual avatar and moves the crop once from %s', async current => {
    const data = profile(current);
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    const preserve = !['REJECTED', 'AI_GENERATED_IMAGE'].includes(current);
    const confirm = vi.fn(yes);
    const result = await promotePhoto(toUserProfile(data), chosen, confirm, active);
    expect(confirm).toHaveBeenCalledWith(preserve ? 'swap' : 'replace');
    expect(ProfileApi.uploadMedia).not.toHaveBeenCalled();
    expect(ProfileApi.getDownloadUrl).not.toHaveBeenCalled();
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith({ promotePicture: chosen });
    expect(result?.user.pictureTransforms?.[promoted]).toBe('chosen-crop');
    expect(result?.user.avatarKey).toBe(promoted);
    expect(result?.user.pictures).toEqual(preserve ? [promoted, retained, other, fourth] : [promoted, other, fourth]);
    if (preserve) {
      expect(result?.user.pictureTransforms?.[retained]).toBe('old-crop');
    }
    expect(avatarVerdict(result!.user)).toBe('APPROVED');
    expect(result?.user.fieldModerationStatus?.[old]).toBeUndefined();
  });

  it('refuses to reduce the shared three-photo gallery to two assignments', () => {
    const user = toUserProfile(profile('APPROVED'));
    const pictures = ['media/me/chat/avatar', 'media/me/matching/secondary', 'media/me/matching/alternative'];
    const current = { ...user, avatarKey: pictures[0], pictures, photos: pictures,
      fieldModerationStatus: Object.fromEntries(pictures.map(k => [k, 'APPROVED'])) };
    expect(canDeletePhoto(current, pictures[2])).toBe(false);
    expect(canDeletePhoto({ ...current, pictures: [...pictures, pictures[1]] }, pictures[2])).toBe(false);
  });

  it.each(['PENDING', 'APPROVED', 'unreviewed', 'AI_GENERATED_IMAGE', 'SUPERSEDED', 'wrong id', 'wrong base', 'missing', 'duplicate', 'regression', 'future', 'invalid revision', 'later edit'])(
    'recovers an interrupted promotion only by its matching receipt (%s)', async verdict => {
      const data = Object.assign(profile(), { matchingSetup: { promotablePictures: [chosen] } });
      Object.assign(data.matching!, { editToken: 'draft@1' });
      const after = profile();
      Object.assign(after.chat!, { avatarKey: promoted, fieldModerationStatus: verdict === 'unreviewed' ? {} : { [promoted]: ['APPROVED','AI_GENERATED_IMAGE'].includes(verdict) ? verdict : 'PENDING' } });
      Object.assign(after.matching!, { editToken: verdict === 'later edit' ? 'draft@3' : 'draft@2', pictures: [promoted, other, fourth] });
      vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(data).mockResolvedValueOnce(after);
      vi.mocked(ProfileApi.upsertMatching).mockImplementationOnce(async input => {
        expect(input.operationId).toBeTruthy();
        const receipt = {
          operationId: verdict === 'wrong id' ? 'someone-else' : input.operationId,
          baseEditToken: verdict === 'wrong base' ? 'draft@0' : input.editToken,
          editToken: verdict === 'regression' ? 'draft@1' : verdict === 'future' ? 'draft@3'
            : verdict === 'invalid revision' ? 'draft@2@1' : 'draft@2',
          assignedAvatarKey: promoted, outcome: 'COMMITTED',
          avatarReview: verdict === 'AI_GENERATED_IMAGE' ? 'REJECTED' : ['SUPERSEDED', 'APPROVED'].includes(verdict) ? verdict : 'PENDING',
        };
        Object.assign(after, { matchingReceipts: verdict === 'missing' ? [] : verdict === 'duplicate' ? [receipt, receipt] : [receipt] });
        throw new TypeError('socket closed after commit');
      });
      const result = promotePhoto(toUserProfile(data), chosen, yes, active);
      if (verdict === 'later edit') {
        expect((await result)!.user.editToken).toBe('draft@3');
      } else if (['PENDING', 'APPROVED', 'unreviewed', 'AI_GENERATED_IMAGE'].includes(verdict)) {
        expect(avatarVerdict((await result)!.user)).toBe(verdict === 'unreviewed' ? 'PENDING' : verdict);
      } else await expect(result).rejects.toThrow('Profile changed');
      expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    });

  it('makes a matching-only first-picture write without a chat upload when there is no avatar', async () => {
    const data = profile();
    data.chat!.avatarKey = undefined;
    data.matching!.pictures = [other, chosen];
    const persisted = profile('PENDING');
    persisted.chat!.avatarKey = promoted;
    persisted.chat!.fieldModerationStatus = { [promoted]: 'PENDING' };
    persisted.matching!.pictures = [promoted, other];
    vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(data).mockResolvedValueOnce(persisted);
    const result = await promotePhoto(toUserProfile(data), chosen, yes, active);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith({ pictures: [chosen, other] });
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
    expect(ProfileApi.uploadMedia).not.toHaveBeenCalled();
    expect(result?.user.avatarKey).toBe(promoted);
    expect(avatarVerdict(result!.user)).toBe('PENDING');
  });

  it.each(['unreadable', 'other-avatar', 'old-gallery', 'new-draft', 'owner-switch'])(
    'does not confirm the first avatar from an unrelated response (%s)', async failure => {
      const data = profile();
      data.chat!.avatarKey = undefined;
      data.matching!.pictures = [other, chosen];
      Object.assign(data.matching!, { editToken: 'same@1' });
      const persisted = profile();
      persisted.chat!.avatarKey = failure === 'other-avatar' ? saved : promoted;
      persisted.matching!.pictures = [failure === 'old-gallery' ? chosen : persisted.chat!.avatarKey, other];
      Object.assign(persisted.matching!, { editToken: failure === 'new-draft' ? 'different@2' : 'same@2' });
      let switched = false;
      vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(data).mockImplementationOnce(async () => {
        if (failure === 'unreadable') throw new Error('offline');
        switched = failure === 'owner-switch';
        return persisted;
      });
      await expect(promotePhoto(toUserProfile(data), chosen, yes, () => {
        if (switched) throw new Error('Account changed');
      })).rejects.toThrow();
      expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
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

  it('keeps the gallery intact on cancellation, conflict, copy and face check failures', async () => {
    expect(await promotePhoto(me(), chosen, async () => false, active)).toBeNull();
    expect(ProfileApi.getMine).not.toHaveBeenCalled();
    for (const code of ['CONFLICT', 'INTERNAL_ERROR', 'FACE_CHECK_LIMIT', 'FACE_CHECK_UNAVAILABLE']) {
      vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code });
      await expect(promotePhoto(me(), chosen, yes, active)).rejects.toEqual({ code });
    }
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'AVATAR_FACE_MISMATCH' });
    expect(await promotePhoto(me(), chosen, async reason => reason === 'replace', active)).toBeNull();
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(5);
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
    expect(ProfileApi.uploadMedia).not.toHaveBeenCalled();
  });

  it('repeats the same atomic change only after explicit mismatch consent', async () => {
    const data = profile('APPROVED');
    Object.assign(data.matching!, { editToken: 'same@3' });
    vi.mocked(ProfileApi.getMine).mockResolvedValue(data);
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'AVATAR_FACE_MISMATCH' });
    const confirm = vi.fn(yes);
    await promotePhoto(toUserProfile(data), chosen, confirm, active);
    expect(confirm).toHaveBeenCalledWith('mismatch');
    const move = { editToken: 'same@3', promotePicture: chosen };
    expect(vi.mocked(ProfileApi.upsertMatching).mock.calls).toEqual([[move], [{ ...move, keepUnverified: true }]]);
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
  });

  it.each([old, promoted])('does not report a completed swap with an unchanged gallery and avatar %s', async avatar => {
    const stale = profile();
    stale.chat!.avatarKey = avatar;
    vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(profile()).mockResolvedValueOnce(stale);
    vi.mocked(ProfileApi.upsertMatching).mockResolvedValueOnce({ status: 'ACTIVE', lastEditedAt: 2, editToken: 'draft@2' });
    await expect(promotePhoto(me(), chosen, yes, active)).rejects.toThrow('Profile changed');
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
  });

  it('never replays an edit on a new account or when the owner refresh fails', async () => {
    vi.mocked(ProfileApi.getMine).mockResolvedValueOnce(profile()).mockRejectedValueOnce(new Error('offline'));
    await expect(promotePhoto(me(), chosen, yes, active)).rejects.toThrow('offline');
    vi.mocked(ProfileApi.getMine).mockReset().mockResolvedValueOnce(profile()).mockResolvedValueOnce({
      ...profile(), chat: { userId: 'other' },
    });
    await expect(promotePhoto(me(), chosen, yes, active)).rejects.toThrow('Profile changed');
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(2);
    expect(ProfileApi.upsertChat).not.toHaveBeenCalled();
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
    expect(ProfileApi.upsertMatching).toHaveBeenCalledWith({ promotePicture: chosen, pictures: [previous] });
    expect(ProfileApi.uploadMedia).toHaveBeenCalledTimes(1);
    expect(result?.user.pictures).toEqual([promoted, retained, other]);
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

  it('keeps the delete action beside the photo verdict and outside the photo viewer', () => {
    // Four approved photos leave the required three after removal.
    const user = toUserProfile(profile('APPROVED'));
    user.fieldModerationStatus = { ...user.fieldModerationStatus, [other]: 'APPROVED' };
    useAppStore.setState({ currentUser: user });
    const view = render(<MemoryRouter><ToastProvider><ProfileView user={user} /></ToastProvider></MemoryRouter>);
    const remove = view.getByLabelText('Remove photo 2');
    const row = view.getByLabelText('Set photo 2 as profile picture').parentElement!;
    expect(row.lastElementChild).toBe(remove);
    expect(remove.previousElementSibling?.textContent).toContain('Approved');
    expect(view.getByLabelText('View photo 2 full screen').parentElement!.contains(remove)).toBe(false);
    expect(view.queryByLabelText('Remove photo 1')).toBeNull();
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
    await waitFor(() => expect(useAppStore.getState().currentUser?.avatarKey).toBe(promoted));
    // The unkeyed fourth photo moves to slot three and inherits MATCHING approval.
    expect(view.getByText('Choose approved photo')).toBeTruthy();
    expect(view.queryByLabelText('Set photo 2 as profile picture')).toBeNull();
    expect(view.getByLabelText('Set photo 3 as profile picture')).toBeTruthy();
    expect(view.queryByLabelText('View photo 4 full screen')).toBeNull();
  });
});
