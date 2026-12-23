// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DiscoveryCard } from '../features/discovery/DiscoveryCard';
import { IdentityApi } from '../api/identity';
import { ProfileApi } from '../api/profile';
import { sdkClient } from '../api/sdk-client';
import { ProfileView } from '../features/profile/ProfileView';
import { ToastProvider } from '../components/common/Toast';
import { useAppStore } from '../store/app-store';
import type { UserProfile } from '../types';

const searchPlaces = vi.hoisted(() => vi.fn());
vi.mock('../api/sdk-client', () => ({ sdkClient: { searchPlaces, getPlace: vi.fn() } }));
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
  searchPlaces.mockResolvedValue({ places: [pune], $metadata: {} });
  vi.spyOn(ProfileApi, 'upsertMatching').mockResolvedValue({ status: 'ACTIVE', lastEditedAt: 1 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  useAppStore.setState({ currentUser: null });
});

describe('Profile editor places', () => {
  it('stores a selected label using the keyboard without looking up or changing private birth details', async () => {
    renderEditor();
    const location = city('Current Location');
    fireEvent.change(location, { target: { value: '  Pun ' } });
    await screen.findByRole('option', { name: pune.label });
    expect(sdkClient.searchPlaces).toHaveBeenCalledWith(expect.objectContaining({ q: 'Pun' }));
    fireEvent.keyDown(location, { key: 'ArrowDown' });
    fireEvent.keyDown(location, { key: 'Enter' });
    expect(location.value).toBe(pune.label);
    expect(city('Hometown').value).toBe(user.hometown);
    expect(city('Birthplace').value).toBe(birth.placeName);
    expect(sdkClient.getPlace).not.toHaveBeenCalled();
    save();
    expect(write()?.currentLocation).toBe(pune.label);
    expect(write()).not.toHaveProperty('hometown');
    expect(write()).not.toHaveProperty('birthTimePlace');
    await waitFor(() => expect(useAppStore.getState().currentUser?.currentLocation).toBe(pune.label));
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

describe('Profile prompts', () => {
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
    expect(write()?.audioPrompt).toBe('data:audio/wav;base64,AA==');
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

  it('previews likes locally on a staged card and preserves the photo crop and viewer', async () => {
    const photos = ['https://example.com/old.jpg', 'https://example.com/main.jpg'];
    renderEditor({
      photos, pictures: photos, avatarKey: photos[0], height: 181,
      fieldModerationStatus: { [photos[0]]: 'REJECTED' },
      pictureTransforms: { [photos[1]]: 'v1:0.2,0.4,1.5' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. Architect'), { target: { value: '  Designer ' } });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'A walk along the coast.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview Profile' }));
    const modal = screen.getByRole('dialog', { name: 'Draft preview' });
    const article = within(modal).getByRole('article');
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
    expect(document.body.contains(modal)).toBe(true);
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
    expect(document.body.contains(modal)).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.body.contains(modal)).toBe(false));
    expect(ProfileApi.upsertMatching).not.toHaveBeenCalled();
  });

  it('never invents an age, lifestyle, preferences or interests for a sparse profile', async () => {
    renderEditor({ age: undefined });
    fireEvent.click(screen.getByRole('button', { name: 'Preview Profile' }));
    const card = screen.getByRole('article');
    expect(card.textContent).not.toMatch(/25|Monogamous|Travel|Fitness|Coffee|Lifestyle|Spiritual|English/i);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.body.contains(card)).toBe(false));
    save();
    await waitFor(() => expect(ProfileApi.upsertMatching).toHaveBeenCalledTimes(1));
    for (const key of ['gender', 'interestedIn', 'relationshipType', 'wantsKids', 'smokingStatus',
      'drinkingStatus', 'religion', 'starSign', 'languages', 'interests'] as const) {
      expect(write()?.[key]).toBeUndefined();
    }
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
