// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TopBar } from '../app/TopBar';
import { DiscoveryCard } from '../features/discovery/DiscoveryCard';
import { FieldStatus } from '../components/profile/FieldStatus';
import { DiscoveryPreviewCard } from '../components/profile/DiscoveryPreviewCard';
import { IdentityApi } from '../api/identity';
import { ProfileApi } from '../api/profile';
import { chatDetails, saveChatDetails } from '../features/profile/ChatProfileCard';
import { sdkClient } from '../api/sdk-client';
import { ProfileView } from '../features/profile/ProfileView';
import { ToastProvider } from '../components/common/Toast';
import { useAppStore } from '../store/app-store';
import type { UserProfile } from '../types';

const { searchPlaces, getPlace } = vi.hoisted(() => ({ searchPlaces: vi.fn(), getPlace: vi.fn() }));
vi.mock('../api/sdk-client', () => ({ sdkClient: { searchPlaces, getPlace } }));
vi.mock('../components/profile/PhotoStatsBadge', () => ({ PhotoStatsBadge: () => null, useMyPhotoStats: () => ({}) }));

const pune = { placeId: 'place-1', label: 'Pune, Maharashtra, India' };
const birth = { time: '08:00', latitude: 30.91, longitude: 75.85, timeZone: 'Asia/Kolkata', placeName: 'Ludhiana' };
const user: UserProfile = {
  userId: 'me', id: 'me', name: 'Ava', displayName: 'Ava', photos: [], matchingStatus: 'ACTIVE',
  hometown: 'Delhi', currentLocation: 'Legacy location', birthTimePlace: birth,
  birthDetails: { date: '1995-01-01' }, age: 31, birthDateOnFile: true,
};

const renderEditor = (patch: Partial<UserProfile> = {}) => {
  const profile = { ...user, ...patch };
  useAppStore.setState({ currentUser: profile });
  render(<MemoryRouter><ToastProvider><ProfileView user={profile} /></ToastProvider></MemoryRouter>);
};
const city = (name: string) => screen.getByRole('combobox', { name }) as HTMLInputElement;
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
const write = () => vi.mocked(ProfileApi.upsertMatching).mock.calls.at(-1)?.[0];

beforeEach(() => {
  getPlace.mockResolvedValue({ ...pune, latitude: 18.52, longitude: 73.85, $metadata: {} });
  searchPlaces.mockResolvedValue({ places: [pune], $metadata: {} });
  vi.spyOn(ProfileApi, 'upsertMatching').mockResolvedValue({ status: 'ACTIVE', lastEditedAt: 1, editToken: 'draft@1' });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  useAppStore.setState({ currentUser: null });
});

describe('one profile save action', () => {
  const saveButton = () => screen.queryByRole('button', { name: 'Save Changes' }) as HTMLButtonElement | null;
  const name = () => screen.getByPlaceholderText('Your first name');
  const bio = () => screen.getByPlaceholderText(/Share a hobby/);
  const set = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
  function start(changes: Partial<UserProfile> = {}) {
    const chat = vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({ status: 'OK' } as never);
    const refresh = vi.fn();
    function Editor() {
      const owner = useAppStore(store => store.currentUser)!;
      return <ProfileView user={owner} onSaved={refresh} />;
    }
    useAppStore.setState({ currentUser: { ...user, editToken: 'draft@0', chatEditToken: 'chat@2', ...changes } });
    render(<MemoryRouter><ToastProvider><Editor /></ToastProvider></MemoryRouter>);
    return { chat, refresh };
  }

  it('skips chat writes for an unchanged or reverted name while review is pending', async () => {
    const { chat } = start({ chatModerationStatus: 'PENDING_TEXT' });
    set(name(), 'Ava M');
    expect(saveButton()?.disabled).toBe(false);
    set(name(), '  Ava  ');
    expect(saveButton()).toBeNull();
    const owner = useAppStore.getState().currentUser!;
    await saveChatDetails(owner, chatDetails(owner, { displayName: '  Ava  ' }));
    expect(chat).not.toHaveBeenCalled();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('describes the changed sections inside the save button and removes it on undo', () => {
    start();
    expect(saveButton()).toBeNull();
    set(name(), '  Ava ');
    set(bio(), '  ');
    expect(saveButton()).toBeNull();
    set(name(), 'Isha');
    const button = screen.getByRole('button', { name: 'Save Changes', description: /Unsaved changes.*Chat profile/ });
    expect(within(button).getByText('Unsaved changes')).toBeTruthy();
    expect(within(button).getByText('Chat profile')).toBeTruthy();
    set(bio(), 'Hiking');
    expect(within(button).getByText('Chat and matching profiles')).toBeTruthy();
    set(name(), 'Ava');
    expect(within(button).getByText('Matching profile')).toBeTruthy();
    set(bio(), '');
    expect(saveButton()).toBeNull();
  });

  it.each([undefined, 'ACTIVE'] as const)('saves chat alone with matching %s', async matchingStatus => {
    const { chat, refresh } = start({ matchingStatus });
    set(name(), '  Ava M  ');
    save();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(chat).toHaveBeenCalledWith({ editToken: 'chat@2', displayName: 'Ava M' });
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    expect(saveButton()).toBeNull();
    expect(useAppStore.getState().currentUser?.displayName).toBe('Ava M');
  });

  it('clears the generated-name marker when a replacement is pending and preserves other verdicts', async () => {
    const { refresh } = start({ fieldModerationStatus: {
      displayName: 'APPROVED', generatedDisplayName: 'APPROVED', bio: 'APPROVED',
    } });
    set(name(), 'Ava M');
    save();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(useAppStore.getState().currentUser?.fieldModerationStatus).toEqual({ displayName: 'PENDING', bio: 'APPROVED' });
  });

  it('commits both edits once, uses separate tokens and refreshes only after both', async () => {
    const { chat, refresh } = start();
    let finish!: () => void;
    chat.mockImplementationOnce(() => new Promise(done => { finish = () => done({ status: 'OK' } as never); }));
    set(name(), 'Ava M');
    set(bio(), 'Hiking');
    save();
    const loading = await screen.findByRole('button', { name: /Saving chat profile/ });
    expect((loading as HTMLButtonElement).disabled).toBe(true);
    expect(loading.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(loading);
    expect(refresh).not.toHaveBeenCalled();
    expect(chat).toHaveBeenCalledTimes(1);
    expect(chat).toHaveBeenCalledWith({ editToken: 'chat@2', displayName: 'Ava M' });
    expect(write()).toEqual({ editToken: 'draft@0', bio: 'Hiking' });
    await act(async () => finish());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().currentUser).toMatchObject({
      displayName: 'Ava M', bio: 'Hiking', editToken: 'draft@1',
      fieldModerationStatus: { bio: 'PENDING', displayName: 'PENDING' },
    });
    expect(saveButton()).toBeNull();
  });

  it('keeps only failed chat edits pending after the matching write succeeded', async () => {
    const { chat, refresh } = start();
    chat.mockRejectedValueOnce(new Error('offline'));
    set(name(), 'Ava M');
    set(bio(), 'Hiking');
    save();
    await screen.findByText(/Matching profile saved.*chat changes/);
    expect(screen.getByText('Chat profile')).toBeTruthy();
    expect(screen.getByDisplayValue('Ava M')).toBeTruthy();
    expect(useAppStore.getState().currentUser).toMatchObject({ displayName: 'Ava', bio: 'Hiking' });
    save();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(chat).toHaveBeenCalledTimes(2);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    expect(saveButton()).toBeNull();
  });

  it('preserves both drafts on a matching failure and delays the chat write until retry', async () => {
    const { chat, refresh } = start();
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce(new Error('offline'));
    set(name(), 'Ava M');
    set(bio(), 'Hiking');
    save();
    await screen.findByText(/Profile save failed/);
    expect(screen.getByText('Chat and matching profiles')).toBeTruthy();
    expect(chat).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(chat).toHaveBeenCalledTimes(1);
    expect(saveButton()).toBeNull();
  });

  it('validates both sections before writing and only sends a confirmed birth date to chat', async () => {
    const { chat, refresh } = start({ birthDetails: { date: '1995-01-01', provisional: true }, height: 170 });
    set(bio(), 'Hiking');
    set(screen.getByLabelText(/Date of birth \*/), '1994-05-15');
    save();
    expect(chat).not.toHaveBeenCalled();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: /checked my date of birth/ }));
    set(screen.getByDisplayValue('170'), '700');
    save();
    expect(chat).not.toHaveBeenCalled();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    set(screen.getByDisplayValue('700'), '170');
    save();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(chat).toHaveBeenCalledWith({ editToken: 'chat@2', birthDetails: { date: '1994-05-15' } });
    expect(write()).toEqual({ editToken: 'draft@0', bio: 'Hiking' });
    expect(saveButton()).toBeNull();
  });

  it('does not apply a late chat result to another member', async () => {
    const { chat, refresh } = start();
    let finish!: () => void;
    chat.mockImplementationOnce(() => new Promise(done => { finish = () => done({ status: 'OK' } as never); }));
    set(name(), 'Ava M');
    save();
    const other = { ...user, id: 'other', userId: 'other', name: 'Sam', displayName: 'Sam' };
    act(() => useAppStore.setState({ currentUser: other }));
    await act(async () => finish());
    expect(useAppStore.getState().currentUser).toBe(other);
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue('Ava M')).toBeNull();
    expect(saveButton()).toBeNull();
  });

  it('reports an automatic voice save without prompting to save it twice', async () => {
    const { chat } = start({ audioPrompt: 'voice.m4a' });
    let finish!: () => void;
    vi.mocked(ProfileApi.upsertMatching).mockImplementationOnce(() => new Promise(done => {
      finish = () => done({ status: 'ACTIVE', lastEditedAt: 1, editToken: 'draft@1' });
    }));
    fireEvent.click(screen.getByTitle('Remove Voice Note'));
    expect(screen.getAllByText('Saving voice prompt…').length).toBeGreaterThan(0);
    expect(saveButton()).toBeNull();
    expect(write()).toEqual({ editToken: 'draft@0', audioPrompt: '' });
    await act(async () => finish());
    expect(screen.queryByText('Saving voice prompt…')).toBeNull();
    expect(saveButton()).toBeNull();
    expect(chat).not.toHaveBeenCalled();
  });

  it('shows progress for an automatic photo save and keeps typed details for the manual save', async () => {
    const { chat } = start({ matchingStatus: undefined, avatarKey: 'media/me/chat/avatar.jpg' });
    let finish!: () => void;
    chat.mockImplementationOnce(() => new Promise(done => { finish = () => done({ status: 'OK' } as never); }));
    set(name(), 'Ava M');
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(screen.getByText('Saving photo changes…').closest('button')).toBe(saveButton());
    expect(saveButton()?.disabled).toBe(true);
    expect(chat).toHaveBeenCalledWith({ editToken: 'chat@2', clearAvatar: true });
    await act(async () => finish());
    expect(screen.queryByText('Saving photo changes…')).toBeNull();
    expect(screen.getByDisplayValue('Ava M')).toBeTruthy();
    expect(saveButton()?.disabled).toBe(false);
    expect(chat).toHaveBeenCalledTimes(1);
  });
});

describe('editing across concurrent owner changes', () => {
  const initialState = useAppStore.getState().userState;
  afterEach(() => useAppStore.setState({ userState: initialState }));

  function live(patch: Partial<UserProfile>) {
    function Editor() {
      const current = useAppStore(state => state.currentUser)!;
      return <ProfileView user={current} openMatchingBuilder />;
    }
    useAppStore.setState({ currentUser: { ...user, ...patch },
      userState: { subscriptionTier: 'INFINITY', matching: { status: 'OFF' } } as NonNullable<typeof initialState> });
    render(<MemoryRouter><ToastProvider><Editor /></ToastProvider></MemoryRouter>);
    return (next: Partial<UserProfile>) => act(() => {
      useAppStore.setState({ currentUser: { ...user, ...next } });
    });
  }

  it.each(['Current Location', 'Hometown', 'Birthplace'])('A2 keeps %s bound to its original revision', async label => {
    let resolve!: (place: Awaited<ReturnType<typeof ProfileApi.getPlace>>) => void;
    vi.spyOn(ProfileApi, 'getPlace').mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const refresh = live({ editToken: 'legacy@3' });
    fireEvent.change(city(label), { target: { value: 'Pun' } });
    fireEvent.click(await screen.findByRole('option', { name: pune.label }));
    refresh({ editToken: 'assigned@5', currentLocation: 'Remote', hometown: 'Remote',
      birthTimePlace: { ...birth, placeName: 'Remote' } });
    await act(async () => resolve({ ...pune, latitude: 18.5, longitude: 73.8, timeZone: 'Asia/Kolkata', $metadata: {} }));
    save();
    expect(write()?.editToken).toBe('legacy@3');
    expect(write()?.birthTimePlace?.placeName ?? write()?.currentLocation ?? write()?.hometown).toBe(pune.label);
  });

  it.each(['Current Location', 'Birthplace'])('A2 ignores %s from a retired draft', async label => {
    let resolve!: (place: Awaited<ReturnType<typeof ProfileApi.getPlace>>) => void;
    vi.spyOn(ProfileApi, 'getPlace').mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const refresh = live({ editToken: 'first@3' });
    fireEvent.change(city(label), { target: { value: 'Pun' } });
    fireEvent.click(await screen.findByRole('option', { name: pune.label }));
    refresh({ editToken: 'second@1', currentLocation: 'Remote', birthTimePlace: { ...birth, placeName: 'Remote' } });
    await act(async () => resolve({ ...pune, latitude: 18.5, longitude: 73.8, timeZone: 'Asia/Kolkata', $metadata: {} }));
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    expect(city(label).value).toBe('Remote');
  });

  it('A3 preserves the chosen question before the answer is typed', async () => {
    const refresh = live({ editToken: 'id@3' });
    const choice = screen.getByLabelText('Choose a prompt') as HTMLSelectElement;
    const promptId = choice.options[2].value;
    fireEvent.change(choice, { target: { value: promptId } });
    refresh({ editToken: 'id@4', bio: 'External' });
    expect(choice.value).toBe(promptId);
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Brunch' } });
    save();
    expect(write()?.prompts).toEqual([{ promptId, answer: 'Brunch' }]);
  });

  it('A3 does not reassign an answer when the question was taken elsewhere', () => {
    const refresh = live({ editToken: 'id@3' });
    const choice = screen.getByLabelText('Choose a prompt') as HTMLSelectElement;
    const promptId = choice.options[2].value;
    fireEvent.change(choice, { target: { value: promptId } });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Brunch' } });
    refresh({ editToken: 'id@4', prompts: [{ promptId, answer: 'Remote' }] });
    save();
    expect(screen.getByText(/answered elsewhere/)).toBeTruthy();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('A3 keeps an answer recoverable when another device fills the last prompt slot', () => {
    const refresh = live({ editToken: 'id@3' });
    const choice = screen.getByLabelText('Choose a prompt') as HTMLSelectElement;
    const ids = Array.from(choice.options, option => option.value);
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Brunch' } });
    refresh({ editToken: 'id@4', prompts: ids.slice(1, 6).map(promptId => ({ promptId, answer: 'Remote' })) });
    save();
    expect(screen.getByText(/prompts are full/)).toBeTruthy();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: /Remove prompt/ })[0]);
    expect(screen.getByDisplayValue('Brunch')).toBeTruthy();
  });

  it('keeps first-draft answers on a chat refresh and discards them after erasure', () => {
    const refresh = live({ matchingStatus: undefined, chatEditToken: 'chat~new:first' });
    fireEvent.change(screen.getByPlaceholderText(/Share a hobby/), { target: { value: 'Private answer' } });
    refresh({ matchingStatus: undefined, chatEditToken: 'updated~new:first' });
    expect(screen.getByDisplayValue('Private answer')).toBeTruthy();
    refresh({ matchingStatus: undefined, chatEditToken: 'updated~new:next' });
    expect(screen.queryByDisplayValue('Private answer')).toBeNull();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('never retries an old create with a fresh token after an opt-out', async () => {
    live({ matchingStatus: undefined, chatEditToken: 'chat~new:first' });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'CONFLICT' });
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValueOnce({
      chat: { userId: 'me', displayName: 'Ava', editToken: 'updated~new:next' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Share a hobby/), { target: { value: 'Private answer' } });
    save();
    await screen.findByText(/previous matching profile was removed/);
    expect(vi.mocked(ProfileApi.upsertMatching).mock.calls).toEqual([
      [{ bio: 'Private answer', editToken: 'new:first' }],
    ]);
    expect(useAppStore.getState().currentUser?.chatEditToken).toBe('updated~new:next');
  });

  it('B1 requires review before adopting a draft created elsewhere', () => {
    const refresh = live({ matchingStatus: undefined });
    fireEvent.change(screen.getByPlaceholderText(/Share a hobby/), { target: { value: 'Mine' } });
    refresh({ matchingStatus: 'DRAFT', editToken: 'other@2', bio: 'Other' });
    save();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Mine')).toBeTruthy();
    fireEvent.click(screen.getByText('Discard my changes and review'));
    expect(screen.getByDisplayValue('Other')).toBeTruthy();
  });

  it('B2 rebases a bio edit without re-submitting a remote removal', async () => {
    const refresh = live({ editToken: 'id@2', bio: 'Old', work: 'Writer' });
    fireEvent.change(screen.getByDisplayValue('Old'), { target: { value: 'Mine' } });
    refresh({ editToken: 'id@3', bio: 'Old', work: undefined });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'CONFLICT' })
      .mockResolvedValueOnce({ status: 'ACTIVE', lastEditedAt: 2, editToken: 'id@4' });
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValueOnce({
      chat: { userId: 'me' }, matching: { userId: 'me', status: 'ACTIVE', editToken: 'id@3', bio: 'Old' },
    } as Awaited<ReturnType<typeof ProfileApi.getMine>>);
    save();
    await waitFor(() => expect(useAppStore.getState().currentUser?.bio).toBe('Mine'));
    expect(vi.mocked(ProfileApi.upsertMatching).mock.calls).toEqual([
      [{ bio: 'Mine', editToken: 'id@2' }], [{ bio: 'Mine', editToken: 'id@3' }],
    ]);
  });

  it.each(['first@5', 'other@1'])('B4 discards a delayed receipt after %s arrives', async editToken => {
    let finish!: (result: Awaited<ReturnType<typeof ProfileApi.upsertMatching>>) => void;
    vi.mocked(ProfileApi.upsertMatching).mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const refresh = live({ editToken: 'first@3', bio: 'Old' });
    fireEvent.change(screen.getByDisplayValue('Old'), { target: { value: 'Mine' } });
    save();
    refresh({ editToken, bio: 'Newer' });
    await act(async () => finish({ status: 'ACTIVE', lastEditedAt: 2, editToken: 'first@4' }));
    expect(useAppStore.getState().currentUser).toMatchObject({ editToken, bio: 'Newer' });
  });

});

describe('D2 background owner refresh', () => {
  function renderLegacy() {
    function Editor() {
      const profile = useAppStore(state => state.currentUser)!;
      return <ProfileView user={profile} />;
    }
    useAppStore.setState({ currentUser: { ...user, bio: 'Outdated', editToken: 'legacy@3' } });
    render(<MemoryRouter><ToastProvider><Editor /></ToastProvider></MemoryRouter>);
    return () => act(() => useAppStore.setState({
      currentUser: { ...user, bio: 'Updated on another device', editToken: 'assigned@5' },
    }));
  }

  it('refreshes the visible text and edit condition together on a clean form', async () => {
    const refresh = renderLegacy();
    refresh();
    fireEvent.change(screen.getByDisplayValue('Updated on another device'), { target: { value: 'Edited' } });
    save();
    await waitFor(() => expect(write()).toEqual({ bio: 'Edited', editToken: 'assigned@5' }));
  });

  it('keeps unsaved edits bound to the original condition on a dirty form', async () => {
    const refresh = renderLegacy();
    fireEvent.change(screen.getByDisplayValue('Outdated'), { target: { value: 'In progress' } });
    refresh();
    expect(screen.getByDisplayValue('In progress')).toBeTruthy();
    save();
    await waitFor(() => expect(write()).toEqual({ bio: 'In progress', editToken: 'legacy@3' }));
  });
});

it('D4 retains gallery approvals across a second optimistic text review', async () => {
  const pictures = ['media/me/chat/a', 'media/me/matching/b', 'media/me/matching/c'];
  renderEditor({
    avatarKey: pictures[0], pictures, moderationStatus: 'PENDING_TEXT', editToken: 'id@1', bio: 'First',
    fieldModerationStatus: { [pictures[0]]: 'APPROVED' },
  });
  fireEvent.change(screen.getByDisplayValue('First'), { target: { value: 'Second' } });
  save();
  await waitFor(() => expect(useAppStore.getState().currentUser?.fieldModerationStatus).toMatchObject({
    [pictures[1]]: 'APPROVED', [pictures[2]]: 'APPROVED',
  }));
});

describe('Profile editor places', () => {
  it('stores the resolved city label without changing private birth details', async () => {
    const label = 'Pune, India';
    getPlace.mockResolvedValueOnce({ ...pune, label, latitude: 18.52, longitude: 73.85, $metadata: {} });
    renderEditor();
    const location = city('Current Location');
    fireEvent.change(location, { target: { value: '  Pun ' } });
    await screen.findByRole('option', { name: pune.label });
    expect(sdkClient.searchPlaces).toHaveBeenCalledWith(expect.objectContaining({ q: 'Pun' }));
    fireEvent.keyDown(location, { key: 'ArrowDown' });
    fireEvent.keyDown(location, { key: 'Enter' });
    await waitFor(() => expect(location.value).toBe(label));
    expect(city('Hometown').value).toBe(user.hometown);
    expect(city('Birthplace').value).toBe(birth.placeName);
    expect(sdkClient.getPlace).toHaveBeenCalledWith({ placeId: pune.placeId, lang: navigator.language });
    save();
    expect(write()?.currentLocation).toBe(label);
    expect(write()).not.toHaveProperty('hometown');
    expect(write()).not.toHaveProperty('birthTimePlace');
    await waitFor(() => expect(useAppStore.getState().currentUser?.currentLocation).toBe(label));
  });

  it('ignores stale results and typed queries and clears only an explicitly removed city', async () => {
    let resolve!: (rows: typeof pune[]) => void;
    const search = vi.spyOn(ProfileApi, 'searchPlaces').mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    renderEditor();
    const location = city('Current Location');
    fireEvent.change(location, { target: { value: 'Pun' } });
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    fireEvent.change(location, { target: { value: '' } });
    await act(async () => resolve([pune]));
    expect(screen.queryByRole('option', { name: pune.label })).toBeNull();
    fireEvent.blur(location);
    expect(location.value).toBe(user.currentLocation);
    fireEvent.click(screen.getByRole('button', { name: 'Clear hometown' }));
    save();
    expect(write()).not.toHaveProperty('currentLocation');
    expect(write()?.hometown).toBe('');
    await waitFor(() => expect(useAppStore.getState().currentUser?.hometown).toBeUndefined());
  });

  it('resolves coordinates only for birthplace and holds Save until the selection resolves', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof ProfileApi.getPlace>>) => void;
    const get = vi.spyOn(ProfileApi, 'getPlace').mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    renderEditor();
    fireEvent.change(city('Birthplace'), { target: { value: 'Pun' } });
    fireEvent.click(await screen.findByRole('option', { name: pune.label }));
    expect(get).toHaveBeenCalledWith(pune.placeId);
    save();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    const result = { ...pune, latitude: 18.52, longitude: 73.85, timeZone: 'Asia/Kolkata', $metadata: {} };
    await act(async () => resolve(result));
    save();
    expect(write()?.birthTimePlace).toEqual({ ...birth, placeName: pune.label, latitude: 18.52, longitude: 73.85 });
    expect(write()).not.toHaveProperty('currentLocation');
    await waitFor(() => expect(useAppStore.getState().currentUser?.birthTimePlace?.placeName).toBe(pune.label));
  });

  it('keeps the old location when search fails and retries a selection after a failed write', async () => {
    vi.spyOn(ProfileApi, 'searchPlaces').mockRejectedValueOnce(new Error('offline'));
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce(new Error('offline'));
    renderEditor();
    const location = city('Current Location');
    fireEvent.change(location, { target: { value: 'Pu' } });
    await screen.findByText(/Place search is unavailable/);
    fireEvent.change(location, { target: { value: 'Pun' } });
    fireEvent.click(await screen.findByRole('option', { name: pune.label }));
    await waitFor(() => expect(location.value).toBe(pune.label));
    save();
    await screen.findByText(/Profile save failed/);
    expect(screen.queryByText('Profile updated successfully!')).toBeNull();
    expect(useAppStore.getState().currentUser?.currentLocation).toBe(user.currentLocation);
    expect(location.value).toBe(pune.label);
    save();
    await waitFor(() => expect(useAppStore.getState().currentUser?.currentLocation).toBe(pune.label));
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(2);
  });
});

describe('Profile field review status', () => {
  it('reveals the compact status on hover, click and focus, then expands when space returns', () => {
    let measure!: () => void;
    let available = 56;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { measure = callback; }
      observe(el: HTMLElement) {
        el.getBoundingClientRect = () => ({ width: el.id ? 92 : available }) as DOMRect;
      }
      disconnect() {}
    });
    render(<FieldStatus status="APPROVED" />);
    const tick = screen.getByRole('button', { name: 'Approved' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(tick);
    expect(screen.getByRole('tooltip').textContent).toBe('Approved');
    fireEvent.mouseLeave(tick);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(tick);
    expect(screen.getByRole('tooltip').textContent).toBe('Approved');
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(tick);
    expect(screen.getByRole('tooltip').textContent).toBe('Approved');
    fireEvent.keyDown(tick, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    available = 92;
    act(() => measure());
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Approved')).toBeTruthy();
  });

  it('associates each saved verdict with its own field and hides stale badges on edit', () => {
    renderEditor({
      bio: 'Weekend hikes', work: 'Architect', education: '', moderationStatus: 'APPROVED',
      fieldModerationStatus: { bio: 'APPROVED', work: 'PENDING', displayName: 'APPROVED', currentLocation: 'REJECTED' },
    });
    const heading = (text: string) => within(screen.getByText(text).parentElement!);
    expect(heading('Work / Job').getByText('Under review')).toBeTruthy();
    expect(heading('Current Location').getByText('Flagged')).toBeTruthy();
    expect(heading('Education').queryByText('Approved')).toBeNull();
    expect(heading('Bio / Story').getByText('Approved')).toBeTruthy();
    expect(heading('Display Name *').getByText('Approved')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Bio / Story'), { target: { value: 'A different story' } });
    fireEvent.change(screen.getByLabelText('Display Name *'), { target: { value: 'Lina' } });
    expect(heading('Bio / Story').queryByText('Approved')).toBeNull();
    expect(heading('Display Name *').queryByText('Approved')).toBeNull();
    fireEvent.change(screen.getByLabelText('Bio / Story'), { target: { value: 'Weekend hikes' } });
    expect(heading('Bio / Story').getByText('Approved')).toBeTruthy();
  });

  it('keeps the saved prompt verdict with the answer when another prompt is removed', () => {
    renderEditor({
      prompts: [{ promptId: 'A', answer: 'A walk' }, { promptId: 'B', answer: 'A swim' }],
      fieldModerationStatus: { 'prompt:0': 'REJECTED', 'prompt:1': 'APPROVED' },
    });
    fireEvent.click(screen.getAllByTitle('Remove prompt')[0]);
    const answer = screen.getByDisplayValue('A swim');
    expect(within(answer.parentElement!).getByText('Approved')).toBeTruthy();
    fireEvent.change(answer, { target: { value: 'A climb' } });
    expect(within(answer.parentElement!).queryByText('Approved')).toBeNull();
  });
});

describe('Profile prompts', () => {
  it('keeps removal beside each verdict and leaves the whole next row for the answer or player', () => {
    renderEditor({
      audioPrompt: 'data:audio/wav;base64,AA==',
      prompts: [{ promptId: 'typical_sunday', answer: 'Cycling' }, { promptId: 'dating_me', answer: 'Picnics' }],
      fieldModerationStatus: { audioPrompt: 'APPROVED', 'prompt:0': 'APPROVED', 'prompt:1': 'PENDING' },
    });
    const answer = screen.getByDisplayValue('Cycling');
    const heading = answer.previousElementSibling as HTMLElement;
    expect(within(heading).getByText('Approved')).toBeTruthy();
    const remove = within(heading).getByRole('button', { name: /Remove prompt.*Typical Sunday/ });
    expect(heading.lastElementChild).toBe(remove);
    expect(answer.classList.contains('w-full')).toBe(true);
    const voice = screen.getByRole('heading', { name: 'Voice prompt' }).parentElement!;
    expect(within(voice).getByText('Approved')).toBeTruthy();
    expect(voice.lastElementChild).toBe(screen.getByTitle('Remove Voice Note'));
    expect(voice.nextElementSibling?.contains(screen.getByLabelText('Play voice prompt'))).toBe(true);
    fireEvent.change(answer, { target: { value: 'Walking' } });
    expect(within(heading).queryByText('Approved')).toBeNull();
    expect(heading.lastElementChild).toBe(remove);
    fireEvent.click(remove);
    expect(screen.queryByDisplayValue('Walking')).toBeNull();
    expect(screen.getByDisplayValue('Picnics')).toBeTruthy();
    expect(screen.getByTitle('Remove Voice Note')).toBeTruthy();
  });

  it('keeps the clear actions next to labels and independent of other saved values', () => {
    renderEditor({ fieldModerationStatus: { hometown: 'APPROVED' } });
    for (const label of ['Hometown', 'Current Location', 'Birth time', 'Birthplace']) {
      const header = screen.getByText(label).parentElement!;
      expect(header.lastElementChild).toBe(screen.getByRole('button', { name: 'Clear ' + label.toLowerCase() }));
      expect(header.nextElementSibling?.contains(screen.getByLabelText(label))).toBe(true);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Clear birth time' }));
    expect((screen.getByLabelText('Birth time') as HTMLInputElement).value).toBe('');
    expect(city('Birthplace').value).toBe('Ludhiana');
  });

  it('gives the voice and written prompt cards separate rows in a single column', () => {
    renderEditor();
    const voice = screen.getByRole('heading', { name: 'Voice prompt' }).closest('section')!;
    const written = screen.getByRole('heading', { name: 'Written Prompts' }).closest('section')!;
    expect(voice.nextElementSibling).toBe(written);
    expect(voice.parentElement?.classList.contains('grid-cols-1')).toBe(true);
  });

  it('keeps existing answers, excludes their preset aliases, and stops at five', async () => {
    const legacy = { promptId: 'Typical Sunday looks like...', answer: 'x'.repeat(400) };
    renderEditor({ prompts: [legacy] });
    const picker = city('Choose a prompt');
    expect(within(picker).queryByRole('option', { name: legacy.promptId })).toBeNull();
    for (let n = 1; n < 5; n++) {
      fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'a'.repeat(250) } });
      fireEvent.click(screen.getByRole('button', { name: 'Add prompt' }));
    }
    expect(screen.queryByLabelText('Choose a prompt')).toBeNull();
    expect(screen.getByText('5 of 5')).toBeTruthy();
    save();
    await waitFor(() => expect(write()?.prompts).toHaveLength(5));
    expect(write()?.prompts?.[0]).toEqual(legacy);
  });

  it('advances to a different question and includes a typed answer in page-level Save', async () => {
    renderEditor();
    const picker = city('Choose a prompt');
    const first = picker.value;
    const answer = screen.getByLabelText('Your answer') as HTMLTextAreaElement;
    expect(answer.maxLength).toBe(250);
    expect(first).toBe('my_boundary');
    expect(answer.value).toBe('');
    fireEvent.change(answer, { target: { value: '  A nice walk.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add prompt' }));
    expect(picker.value).not.toBe(first);
    const next = picker.value;
    fireEvent.change(answer, { target: { value: 'A swim.' } });
    save();
    expect(write()?.prompts).toEqual([{ promptId: first, answer: 'A nice walk.' }, { promptId: next, answer: 'A swim.' }]);
    await waitFor(() => expect(answer.value).toBe(''));
  });

  it('stops a late microphone grant after the user has closed the recorder', async () => {
    let allow!: (stream: MediaStream) => void;
    const getUserMedia = vi.fn(() => new Promise<MediaStream>((resolve) => { allow = resolve; }));
    const stop = vi.fn();
    renderEditor();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    fireEvent.click(screen.getByRole('button', { name: 'Record voice prompt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => allow({ getTracks: () => [{ stop }] } as unknown as MediaStream));
    expect(stop).toHaveBeenCalledOnce();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('clears the last prompt and leaves the recording intact if removal fails', async () => {
    renderEditor({ audioPrompt: 'data:audio/wav;base64,AA==', prompts: [{ promptId: 'Q', answer: 'Example' }] });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByTitle('Remove Voice Note'));
    await screen.findByText('Could not remove voice note.');
    expect(screen.getByRole('button', { name: 'Record again' })).toBeTruthy();
    fireEvent.click(screen.getByTitle('Remove prompt'));
    save();
    expect(write()?.prompts).toEqual([]);
    expect(write()).not.toHaveProperty('audioPrompt');
    await waitFor(() => expect(useAppStore.getState().currentUser?.prompts).toEqual([]));
  });
});

describe('Discovery draft preview', () => {
  it('edits the handle separately, validates it and saves a normalized username', async () => {
    const get = vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ username: 'old.handle' } as never);
    const check = vi.spyOn(IdentityApi, 'checkUsernameAvailability').mockImplementation(async username =>
      ({ username, status: username === 'taken' ? 'TAKEN' : 'AVAILABLE' } as never));
    const put = vi.spyOn(IdentityApi, 'updateUsername').mockResolvedValue({ username: 'new.handle' } as never);
    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Edit username' }));
    const input = await screen.findByDisplayValue('old.handle');
    const checkButton = screen.getByRole('button', { name: 'Check availability' }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: 'x!' } });
    expect(checkButton.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'taken' } });
    fireEvent.click(checkButton);
    await waitFor(() => expect(checkButton.disabled).toBe(false));
    expect(screen.queryByRole('button', { name: 'Save username' })).toBeNull();
    fireEvent.change(input, { target: { value: 'another.name' } });
    fireEvent.click(checkButton);
    await screen.findByRole('button', { name: 'Save username' });
    fireEvent.change(input, { target: { value: ' NEW.Handle ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check availability' }));
    const save = await screen.findByRole('button', { name: 'Save username' });
    expect(check).toHaveBeenLastCalledWith('new.handle');
    expect(put).not.toHaveBeenCalled();
    fireEvent.click(save);
    await screen.findByText('@new.handle');
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(put).toHaveBeenCalledWith('new.handle');
    check.mockRestore();
    get.mockRestore();
    put.mockRestore();
  });

  function measureWorkspace() {
    let resize: (width: number, height: number) => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(node: Element) {
        if (!node.classList.contains('profile-workspace')) return;
        resize = (width, height) => this.callback(
          [{ target: node, contentRect: { width, height } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      disconnect() {}
    });
    return (width = 1200, height = 760) => act(() => resize(width, height));
  }

  it('keeps the active field above the save bar when the keyboard shrinks the editor', () => {
    let resize!: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(node: Element) {
        if (node.classList.contains('profile-editor')) {
          resize = () => this.callback([], this as unknown as ResizeObserver);
        }
      }
      disconnect() {}
    });
    renderEditor();
    const editor = screen.getByRole('region', { name: 'Profile editor' });
    const bio = screen.getByPlaceholderText(/Share a hobby/);
    let height = 520;
    vi.spyOn(editor, 'clientHeight', 'get').mockImplementation(() => height);
    vi.spyOn(editor, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 60, 340, height));
    vi.spyOn(bio, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 380 - editor.scrollTop, 320, 96));
    bio.focus();
    resize();
    height = 160;
    resize();
    expect(bio.getBoundingClientRect().top).toBeGreaterThanOrEqual(60);
    expect(bio.getBoundingClientRect().bottom).toBeLessThanOrEqual(220);
    const top = editor.scrollTop;
    height = 520;
    resize();
    expect(editor.scrollTop).toBe(top);
    expect(document.activeElement).toBe(bio);
  });

  it('shows a side preview only when it fits and retains edits and the collapse choice on resize', () => {
    const resize = measureWorkspace();
    render(<TopBar activeTab="PROFILE" onNavigateToDiscovery={() => {}} />);
    const header = within(screen.getByRole('banner'));
    renderEditor({ prompts: [{ promptId: 'typical_sunday', answer: 'Books' }] });
    const preview = () => screen.queryByRole('complementary', { name: 'Feed preview' });
    const toggle = () => header.getByRole('button', { name: 'Preview' });
    expect(screen.getByRole('heading', { name: 'My profile' }).classList.contains('sr-only')).toBe(true);
    expect(screen.getAllByRole('button', { name: 'Preview' })).toHaveLength(1);
    resize(800);
    expect(preview()).toBeNull();
    expect(toggle().getAttribute('aria-haspopup')).toBe('dialog');
    resize(1300, 220);
    expect(toggle().getAttribute('aria-haspopup')).toBe('dialog');
    resize();
    expect(preview()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Prompts 1 of/ }));
    expect(document.activeElement?.textContent).toContain('Written Prompts');
    const answer = screen.getByLabelText(/Edit answer to Typical Sunday/);
    fireEvent.change(answer, { target: { value: 'Books and coffee' } });
    expect(preview()?.textContent).toContain('Books and coffee');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(header.getByRole('button', { name: 'Hide preview' }));
    expect(preview()).toBeNull();
    resize(600);
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: 'Back to profile' }));
    resize();
    expect(preview()).toBeNull();
    fireEvent.click(header.getByRole('button', { name: 'Show feed preview' }));
    expect(preview()?.textContent).toContain('Books and coffee');
    resize(600);
    expect(preview()).toBeNull();
    expect(screen.getByDisplayValue('Books and coffee')).toBe(answer);
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    save();
    expect(write()?.prompts).toEqual([{ promptId: 'typical_sunday', answer: 'Books and coffee' }]);
  });

  it('keeps the editor mounted and restores the exact field and scroll offset after a full-screen preview', () => {
    const resize = measureWorkspace();
    render(<TopBar activeTab="PROFILE" onNavigateToDiscovery={() => {}} />);
    renderEditor({ prompts: [{ promptId: 'typical_sunday', answer: 'Books' }] });
    resize(390);
    const editor = screen.getByRole('region', { name: 'Profile editor' });
    const input = screen.getByLabelText(/Edit answer to Typical Sunday/);
    fireEvent.change(input, { target: { value: 'Coffee and a long walk' } });
    editor.scrollTop = 510;
    const open = within(screen.getByRole('banner')).getByRole('button', { name: 'Preview' });
    fireEvent.click(open);
    const preview = within(screen.getByRole('dialog', { name: 'Feed preview' }));
    expect(preview.getByRole('article').textContent).toContain('Coffee and a long walk');
    expect(preview.getByRole('button', { name: 'Save Changes' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Save Changes' })).toHaveLength(1);
    editor.scrollTop = 470; // The browser may clamp the offset when the footer moves.
    fireEvent.click(preview.getByRole('button', { name: 'Back to profile' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(open);
    expect(editor.scrollTop).toBe(510);
    expect(screen.getByDisplayValue('Coffee and a long walk')).toBe(input);
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    fireEvent.click(open);
    resize(944, 320);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Feed preview' }).textContent).toContain('Coffee and a long walk');
    resize(943, 320);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeTruthy();
  });

  it('saves both current drafts from the preview and keeps failures and retries inside it', async () => {
    const chat = vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({ status: 'OK' } as never);
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce(new Error('offline'));
    renderEditor({ chatEditToken: 'chat@1', editToken: 'draft@1' });
    fireEvent.change(screen.getByPlaceholderText('Your first name'), { target: { value: 'Maya' } });
    fireEvent.change(screen.getByPlaceholderText(/Share a hobby/), { target: { value: 'Weekend hikes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const dialog = screen.getByRole('dialog', { name: 'Feed preview' });
    const preview = within(dialog);
    expect(preview.getByRole('article').textContent).toContain('Maya');
    expect(preview.getByRole('article').textContent).toContain('Weekend hikes');
    const button = preview.getByRole('button', { name: 'Save Changes', description: /Chat and matching profiles/ });
    fireEvent.click(button);
    expect(button.getAttribute('aria-busy')).toBe('true');
    await preview.findByText(/Profile save failed/);
    expect(chat).not.toHaveBeenCalled();
    fireEvent.click(preview.getByRole('button', { name: 'Save Changes' }));
    await preview.findByText('Profile updated successfully!');
    expect(write()).toEqual({ editToken: 'draft@1', bio: 'Weekend hikes' });
    expect(chat).toHaveBeenCalledExactlyOnceWith({ editToken: 'chat@1', displayName: 'Maya' });
    expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps photo zoom inside the full-screen preview and does not offer to save an unchanged draft', async () => {
    renderEditor({ photos: ['https://example.com/main.jpg'] });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const dialog = screen.getByRole('dialog', { name: 'Feed preview' });
    expect(within(dialog).queryByRole('button', { name: 'Save Changes' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: /photo 1 full screen/ }));
    const viewer = within(dialog).getByRole('dialog', { name: "Ava's photos" });
    fireEvent.keyDown(viewer, { key: 'Escape' });
    expect(document.body.contains(viewer)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
  });

  it('never offers a feed preview on a chat-only profile', () => {
    renderEditor({ matchingStatus: undefined });
    expect(screen.getByText('Your chat profile')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /preview/i })).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Feed preview' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Edit matching profile' })).toBeNull();
  });

  it('previews likes locally on a staged card and preserves the photo crop and viewer', async () => {
    const resize = measureWorkspace();
    const photos = ['https://example.com/old.jpg', 'https://example.com/main.jpg'];
    renderEditor({
      photos, pictures: photos, avatarKey: photos[0], height: 181,
      fieldModerationStatus: { [photos[0]]: 'REJECTED' },
      pictureTransforms: { [photos[1]]: 'v1:0.2,0.4,1.5' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. Architect'), { target: { value: '  Designer ' } });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'A walk along the coast.' } });
    resize();
    const panel = screen.getByRole('complementary', { name: 'Feed preview' });
    const article = within(panel).getByRole('article');
    const card = within(article);
    expect(card.getAllByText('3.0 km away')).toHaveLength(2);
    expect(article.textContent).toContain('Designer');
    expect(article.textContent).toContain('181');
    expect(article.textContent).toContain('A walk along the coast.');
    expect(article.textContent).not.toContain(birth.placeName);
    for (const name of [/Send a rose, 1 left today/, /^Pass$/]) {
      expect((card.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    fireEvent.click(card.getByRole('button', { name: /Comment on work Designer to like/i }));
    const like = screen.getByRole('dialog', { name: /Comment on Ava's work/ });
    fireEvent.click(within(like).getByRole('button', { name: 'Preview like' }));
    await screen.findByText('Like previewed. Nothing was sent.');
    expect(document.body.contains(panel)).toBe(true);
    const img = card.getByAltText('Ava') as HTMLImageElement;
    expect(img.src).toBe(photos[1]);
    Object.defineProperties(img, { naturalWidth: { value: 600 }, naturalHeight: { value: 800 } });
    fireEvent.load(img);
    expect(img.style.width).toBe('150%');
    expect(img.style.left).toBe('0%');
    fireEvent.click(card.getByRole('button', { name: /photo 1 full screen/ }));
    const viewer = screen.getByRole('dialog', { name: "Ava's photos" });
    fireEvent.keyDown(viewer, { key: 'Escape' });
    await waitFor(() => expect(document.body.contains(viewer)).toBe(false));
    expect(document.body.contains(panel)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Hide preview' }));
    await waitFor(() => expect(document.body.contains(panel)).toBe(false));
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('never invents an age, lifestyle, preferences or interests for a sparse profile', async () => {
    const resize = measureWorkspace();
    renderEditor({ age: undefined });
    resize();
    const card = screen.getByRole('article');
    expect(card.textContent).not.toMatch(/25|Monogamous|Travel|Fitness|Coffee|Lifestyle|Spiritual|English/i);
    fireEvent.click(screen.getByRole('button', { name: 'Hide preview' }));
    await waitFor(() => expect(document.body.contains(card)).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Clear hometown' }));
    save();
    await waitFor(() => expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1));
    for (const key of ['gender', 'interestedIn', 'relationshipType', 'wantsKids', 'smokingStatus',
      'drinkingStatus', 'religion', 'starSign', 'languages', 'interests'] as const) {
      expect(write()?.[key]).toBeUndefined();
    }
  });

  it('renders the same details and actions as Discover for the same illustrative viewer', () => {
    const profile = {
      id: 'me', displayName: 'Ava', age: 31, bio: 'Hello', interests: ['HIKING'],
      work: 'Designer', prompts: [{ promptId: 'typical_sunday', answer: 'A long walk' }],
    };
    const { rerender } = render(
      <DiscoveryCard candidate={{ ...profile, distanceKm: 3 }} rosesRemaining={1}
        onRose={vi.fn()} onPass={vi.fn()} onComment={vi.fn()} />
    );
    const readCard = () => {
      const card = screen.getByRole('article');
      return {
        text: card.textContent,
        controls: within(card).getAllByRole('button').map(b => b.getAttribute('aria-label') || b.textContent),
      };
    };
    const live = readCard();
    rerender(<DiscoveryPreviewCard profile={profile} />);
    expect(readCard()).toEqual(live);
  });

  it('matches the real deck controls and text without invoking any matching callbacks', () => {
    const action = vi.fn();
    const props = {
      candidate: { id: 'me', displayName: 'Ava', bio: 'Hello', location: '3.0 km away', interests: ['HIKING'] },
      onRose: action, onPass: action, onComment: action, rosesRemaining: 1,
    };
    const { rerender } = render(<DiscoveryCard {...props} />);
    const labels = () => screen.getAllByRole('button').map(b => b.getAttribute('aria-label') || b.textContent);
    const live = labels();
    const text = screen.getByRole('article').textContent;
    expect(live).toHaveLength(4);
    rerender(<DiscoveryCard {...props} isPreview />);
    expect(labels()).toEqual(live);
    expect(screen.getByRole('article').textContent).toBe(text);
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
    expect(action).not.toHaveBeenCalled();
    rerender(<DiscoveryCard {...props} />);
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
    expect(action).toHaveBeenCalledTimes(live.length);
  });
});

describe('Explicit removals in the matching profile', () => {
  it('sends clear instructions for saved text and height and updates the editor after success', async () => {
    renderEditor({ work: 'Engineer', education: 'MIT', height: 170 });
    for (const field of ['Engineer', 'MIT', '170']) {
      fireEvent.change(screen.getByDisplayValue(field), { target: { value: '' } });
    }
    save();
    expect(JSON.parse(JSON.stringify(write()))).toMatchObject({ work: '', education: '', height: 0 });
    await waitFor(() => expect(useAppStore.getState().currentUser?.height).toBeUndefined());
    expect(useAppStore.getState().currentUser?.work).toBeUndefined();
    expect(useAppStore.getState().currentUser?.education).toBeUndefined();
  });

  it.each(['-175', '175.5', '0', '276'])('refuses invalid height %s without clearing a saved height', (value) => {
    renderEditor({ height: 170 });
    fireEvent.change(screen.getByDisplayValue('170'), { target: { value } });
    save();
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    expect(useAppStore.getState().currentUser?.height).toBe(170);
  });
});

describe('Versioned matching edits', () => {
  it('sends only the changed bio, then safely rebases after a different field was cleared', async () => {
    renderEditor({ editToken: 'draft@1', bio: 'Hello', work: 'Engineer', height: 170 });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'CONFLICT' })
      .mockResolvedValueOnce({ status: 'ACTIVE', lastEditedAt: 3, editToken: 'draft@3' });
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValueOnce({
      chat: { userId: 'me', displayName: 'Ava' },
      matching: { userId: 'me', status: 'ACTIVE', editToken: 'draft@2', bio: 'Hello' },
    } as Awaited<ReturnType<typeof ProfileApi.getMine>>);
    fireEvent.change(screen.getByDisplayValue('Hello'), { target: { value: 'Hi' } });
    save();
    await waitFor(() => expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(2));
    expect(vi.mocked(ProfileApi.upsertMatching).mock.calls.map(([patch]) => patch)).toEqual([
      { bio: 'Hi', editToken: 'draft@1' }, { bio: 'Hi', editToken: 'draft@2' },
    ]);
    expect(useAppStore.getState().currentUser?.work).toBeUndefined();
    expect(useAppStore.getState().currentUser?.height).toBeUndefined();
  });

  it('R7 keeps unsaved text without retrying onto an unproven legacy identity', async () => {
    renderEditor({ editToken: 'legacy@3', bio: 'Hello' });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'CONFLICT' });
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValueOnce({
      chat: { userId: 'me', displayName: 'Ava' },
      matching: { userId: 'me', status: 'ACTIVE', editToken: 'assigned@5', bio: 'Hello' },
    } as Awaited<ReturnType<typeof ProfileApi.getMine>>);
    fireEvent.change(screen.getByDisplayValue('Hello'), { target: { value: 'Keep this' } });
    save();
    await screen.findByText(/Copy any unsaved edits/);
    expect(screen.getByDisplayValue('Keep this')).toBeTruthy();
    expect(screen.queryByText(/profile was removed/)).toBeNull();
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
  });

  it('discards an erased draft instead of creating a replacement on conflict', async () => {
    renderEditor({ editToken: 'old@4', bio: 'Old' });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'CONFLICT' });
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValueOnce({ chat: { userId: 'me', displayName: 'Ava' } });
    fireEvent.change(screen.getByDisplayValue('Old'), { target: { value: 'Hi' } });
    save();
    await screen.findByText(/previous matching profile was removed/);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().currentUser?.matchingStatus).toBeUndefined();
  });

  it('does not retry a conflicting change to the same field', async () => {
    renderEditor({ editToken: 'draft@1', bio: 'Hello' });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'CONFLICT' });
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValueOnce({
      chat: { userId: 'me', displayName: 'Ava' },
      matching: { userId: 'me', status: 'ACTIVE', editToken: 'draft@2', bio: 'Newer' },
    } as Awaited<ReturnType<typeof ProfileApi.getMine>>);
    fireEvent.change(screen.getByDisplayValue('Hello'), { target: { value: 'Hi' } });
    save();
    await screen.findByText(/field changed elsewhere/);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().currentUser?.bio).toBe('Newer');
  });

  it('discards unsaved changes if an expired draft was the only profile item', async () => {
    renderEditor({ editToken: 'draft@1', matchingStatus: 'DRAFT', bio: 'Expired' });
    vi.mocked(ProfileApi.upsertMatching).mockRejectedValueOnce({ code: 'CONFLICT' });
    vi.spyOn(ProfileApi, 'getMine').mockRejectedValueOnce({ status: 404 });
    fireEvent.change(screen.getByDisplayValue('Expired'), { target: { value: 'Hi' } });
    save();
    await screen.findByText(/previous matching profile was removed/);
    expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().currentUser?.bio).toBeUndefined();
  });

  it('leaves legacy interests alone when saving other fields after a downgrade', async () => {
    renderEditor({ editToken: 'id@2', interests: ['ANIMALS', 'ANIMALS', 'COFFEE', 'WELLNESS', 'MUSIC'], bio: 'Hello' });
    fireEvent.change(screen.getByDisplayValue('Hello'), { target: { value: 'Hi' } });
    save();
    await waitFor(() => expect(write()).toEqual({ editToken: 'id@2', bio: 'Hi' }));
  });

  it('uses distinct interests, respects MUST limits and clears the final language', async () => {
    renderEditor({ editToken: 'id@2', languages: ['HINDI'] });
    for (const name of ['Hindi', 'Podcasts', 'Animals', 'Travel', 'Gaming']) {
      fireEvent.click(screen.getByRole('button', { name }));
    }
    expect(screen.getByText(/plan allows up to 3/)).toBeTruthy();
    save();
    await waitFor(() => expect(write()).toEqual({ editToken: 'id@2', languages: [],
      interests: ['PODCASTS', 'ANIMALS', 'TRAVEL'] }));
  });
});

describe('private corrections', () => {
  const submission = {
    id: 'failed-bio', field: 'bio', text: 'Private answer', scope: 'MATCHING' as const,
    reason: 'REJECTED', expiresAt: 4102444800,
  };

  it('keeps the approved bio in the editor and sends a correction only after an explicit action', async () => {
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValue({chat:{userId:'me', displayName:'Ava'}});
    renderEditor({ editToken:'draft@2', bio:'Published', privateSubmissions:[submission] });
    expect(screen.queryByDisplayValue('Private answer')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:/Review Bio/}));
    expect(screen.getByDisplayValue('Published')).toBeTruthy();
    const correction = screen.getByLabelText('Correct Bio');
    expect((correction as HTMLTextAreaElement).value).toBe('Private answer');
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
    fireEvent.change(correction,{target:{value:'Fixed answer'}});
    fireEvent.click(screen.getByText('Submit correction'));
    await waitFor(() => expect(ProfileApi.getMine).toHaveBeenCalled());
    expect(write()).toEqual({editToken:'draft@2',bio:'Fixed answer'});
  });

  it('discards a private correction without posting an ordinary profile edit',async () => {
    vi.spyOn(ProfileApi,'discardCorrection').mockResolvedValue(undefined);
    vi.spyOn(ProfileApi,'getMine').mockResolvedValue({chat:{userId:'me'}});
    renderEditor({editToken:'draft@2', privateSubmissions:[submission]});
    fireEvent.click(screen.getByRole('button',{name:/Review Bio/}));
    fireEvent.click(screen.getByText('Discard submission'));
    await waitFor(() => expect(ProfileApi.discardCorrection).toHaveBeenCalledWith('MATCHING','draft@2','failed-bio'));
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });
});
