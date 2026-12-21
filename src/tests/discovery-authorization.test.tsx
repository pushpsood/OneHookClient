// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberPhotoLink, takePhotoLink } from '../api/photo-link';
import { ProfileApi } from '../api/profile';
import { viewPasses } from '../lib/view-pass';
import { usePhoto, type PhotoSize } from '../utils/media-url';

function fixture() {
  const request = vi.spyOn(ProfileApi, 'getDownloadUrl').mockImplementation(async (key, photoSize) => ({
    downloadUrl: 'https://s3.example/' + key + '/' + photoSize,
    discoveryUrl: photoSize === 'AVATAR' ? 'https://s3.example/paired' : undefined,
    expiresInSeconds: 900,
    photoSize,
  }));
  const fetch = vi.fn(async (_url: string) => new Response('photo'));
  vi.stubGlobal('fetch', fetch);
  return { request, fetch };
}

async function open(variant: PhotoSize, key = 'media/peer/matching/photo') {
  const hook = renderHook(() => usePhoto(key, variant));
  await waitFor(() => expect(hook.result.current.actual).toBe(variant));
  hook.unmount();
}

beforeEach(() => {
  viewPasses.clear();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:photo';
    static revokeObjectURL = () => {};
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Discovery authorization from a matching avatar', () => {
  it('fetches on demand only and never reuses the link for full screen', async () => {
    const { request, fetch } = fixture();
    await open('AVATAR');
    expect(fetch).toHaveBeenCalledTimes(1);
    await open('DISCOVERY');
    expect(fetch.mock.calls[1][0]).toBe('https://s3.example/paired');
    await open('SOURCE');
    await open('SOURCE');
    expect(request.mock.calls.map(c => c[1])).toEqual(['AVATAR', 'SOURCE', 'SOURCE']);
  });

  it.each(['key', 'pass', 'timeout'])('re-authorizes after a change to %s', async (reason) => {
    const { request, fetch } = fixture();
    await open('AVATAR');
    if (reason === 'pass') viewPasses.clear('profile.matching');
    if (reason === 'timeout') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 21_000);
    await open('DISCOVERY', reason === 'key' ? 'media/peer/matching/other' : undefined);
    expect(fetch.mock.calls.some(c => c[0].endsWith('/paired'))).toBe(false);
    expect(request.mock.calls.map(c => c[1])).toEqual(['AVATAR', 'DISCOVERY']);
  });

  it('falls back once on a missing derivative', async () => {
    const { request, fetch } = fixture();
    await open('AVATAR');
    fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await open('DISCOVERY');
    expect(request.mock.calls.map(c => c[1])).toEqual(['AVATAR', 'DISCOVERY']);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('Optional HTTP photo link', () => {
  const url = 'https://bucket.example/media/peer/.published/f/abc/DISCOVERY?X-Amz-Expires=30';
  const avatar = () => ({
    photoSize: 'AVATAR',
    downloadUrl: 'https://bucket.example/media/peer/.published/f/abc/AVATAR?X-Amz-Expires=900',
  });
  const link = (target: string) => '<' + target + '>; rel="alternate"; title="DISCOVERY"';

  it('attaches the alternate to its own response exactly once', () => {
    const first = avatar();
    rememberPhotoLink(first, link(url));
    expect(takePhotoLink(avatar())).toBeUndefined();
    expect(takePhotoLink(first)).toBe(url);
    expect(takePhotoLink(first)).toBeUndefined();
  });

  it.each([
    link(url.replace('bucket.example', 'other.example')),
    link(url.replace('/abc/', '/another/')),
    link(url.replace('DISCOVERY', 'SOURCE')),
    link(url.replace('30', '900')),
    link('not-a-url'),
    'broken',
  ])('ignores a mismatched link %s', (header) => {
    const data = avatar();
    rememberPhotoLink(data, header);
    expect(takePhotoLink(data)).toBeUndefined();
  });
});
