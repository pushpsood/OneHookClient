// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DiscoveryCard } from '../features/discovery/DiscoveryCard';
import { useAppStore } from '../store/app-store';
import { getCachedMediaPreview, setCachedMediaPreview } from '../utils/profile-image';
import { prepareProfileUpload } from '../utils/profile-upload';
import { profilePhotoFrame } from '../utils/photo-transform';

afterEach(cleanup);
const photo = 'https://example.com/portrait.jpg';
const movie = 'https://example.com/clip';
const profile = {
  id: 'u', displayName: 'Ava', pictures: [photo], videos: [movie],
  work: 'Artist', languages: ['FRENCH', 'SPANISH'], interests: ['ART'],
  pictureTransforms: { [photo]: 'v1:0.75,0.5,1' },
};

describe('profile media', () => {
  it('only converts photos the publication service cannot decode', async () => {
    for (const type of ['image/jpeg', 'image/png', 'video/mp4', 'audio/mp4']) {
      const input = new Blob(['bytes'], { type });
      expect(await prepareProfileUpload(input)).toBe(input);
    }
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 800, height: 400, close }));
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => {
      done(new Blob(['converted'], { type }));
    });
    try {
      const result = await prepareProfileUpload(new Blob(['webp'], { type: 'image/webp' }));
      expect(result.type).toBe('image/jpeg');
      expect(close).toHaveBeenCalledOnce();
    } finally {
      encode.mockRestore();
      context.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('isolates local originals and signed previews when switching users', () => {
    const start = useAppStore.getState().currentUser;
    const key = 'media/owner/matching/main';
    try {
      useAppStore.setState({ currentUser: { id: 'owner' } as never });
      setCachedMediaPreview(key, 'data:image/jpeg;base64,owner');
      useAppStore.setState({ currentUser: { id: 'visitor' } as never });
      expect(getCachedMediaPreview(key)).toBeUndefined();
      setCachedMediaPreview(key, 'https://example.com/crop', 10);
      expect(getCachedMediaPreview(key)).toBeUndefined();
    } finally {
      useAppStore.setState({ currentUser: start });
    }
  });
  it('keeps landscape and portrait crops inside the viewport and never flashes the original', () => {
    expect(profilePhotoFrame(0)).toEqual({ visibility: 'hidden' });
    expect(parseFloat(String(profilePhotoFrame(2, profile.pictureTransforms[photo]).left))).toBeCloseTo(-150);
    expect(profilePhotoFrame(0.5, 'v1:0,1,2')).toEqual({ width: '200%', height: '300%', left: '0%', top: '-200%' });
  });
  it.each([true, false])('uses one bounded crop and swipes between a picture and an extensionless video, preview %s', preview => {
    render(<DiscoveryCard candidate={profile} isPreview={preview} allowPhotoZoom />);
    fireEvent.click(screen.getByRole('button', { name: /photo 1 full screen/ }));
    const dialog = screen.getByTestId('photo-lightbox');
    const image = within(dialog).getByAltText(/Ava, photo/) as HTMLImageElement;
    Object.defineProperties(image, { naturalWidth: { value: 800 }, naturalHeight: { value: 400 } });
    fireEvent.load(image);
    expect(parseFloat(image.style.left)).toBeCloseTo(-150);
    expect(image.parentElement?.classList.contains('overflow-hidden')).toBe(true);
    expect(dialog.textContent).not.toMatch(/views/i);
    fireEvent.touchStart(dialog, { touches: [{ clientX: 200, clientY: 100 }] });
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [{ clientX: 10, clientY: 100 }] });
    expect(dialog.querySelector('video')?.getAttribute('src')).toBe(movie);
    expect(dialog.textContent).toContain('2 of 2');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(dialog.querySelector('video')).toBeNull();
  });
  it('targets the selected field without forwarding private text as a reference', () => {
    const onComment = vi.fn();
    render(<DiscoveryCard candidate={profile} onComment={onComment} />);
    fireEvent.click(screen.getByRole('button', { name: /work Artist/ }));
    fireEvent.click(screen.getByRole('button', { name: /language Spanish/ }));
    expect(onComment.mock.calls.map(([target]) => [target.type, target.ref])).toEqual([
      ['FIELD', 'work'], ['FIELD', 'languages:SPANISH'],
    ]);
  });
});
