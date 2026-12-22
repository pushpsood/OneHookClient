// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProfileApi } from '../api/profile';
import { MediaImage } from '../components/common/MediaImage';
import { FALLBACK_PROFILE_IMAGE } from '../utils/profile-image';
import { useMediaSrc, useVoiceSource } from '../utils/media-url';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Member photos', () => {
  it('uses a local placeholder for missing and failed photos', () => {
    const { rerender } = render(<MediaImage alt="Member" />);
    const photo = screen.getByRole('img');
    expect(FALLBACK_PROFILE_IMAGE).toBe('/media/profile-placeholder.svg');
    expect(photo.getAttribute('src')).toBe(FALLBACK_PROFILE_IMAGE);
    rerender(<MediaImage alt="Member" src="/missing.jpg" />);
    fireEvent.error(photo);
    expect(photo.getAttribute('src')).toBe(FALLBACK_PROFILE_IMAGE);
  });

  it('never renders the previous member on the first frame of a new private photo', async () => {
    const frames: string[] = [];
    const first = '/first-member.jpg';
    vi.spyOn(ProfileApi, 'getDownloadUrl')
      .mockResolvedValueOnce({ downloadUrl: first, expiresInSeconds: 300 })
      .mockRejectedValueOnce(new Error('Unavailable'));

    function Probe({ photo }: { photo: string }) {
      frames.push(useMediaSrc(photo));
      return null;
    }
    const { rerender } = render(<Probe photo="media/first/avatar.jpg" />);
    await waitFor(() => expect(frames.at(-1)).toBe(first));
    frames.length = 0;
    rerender(<Probe photo="media/second/avatar.jpg" />);
    expect(frames[0]).toBe(FALLBACK_PROFILE_IMAGE);
    await waitFor(() => expect(frames.length).toBeGreaterThan(1));
    expect(frames).not.toContain(first);
  });
});

describe('Voice prompt playback', () => {
  it('uses a local recording without resolving its pending upload key', () => {
    const sign = vi.spyOn(ProfileApi, 'getDownloadUrl');
    function Preview() {
      const voice = useVoiceSource('pending/me/matching/voice', 'blob:my-recording');
      return <audio data-testid="voice" src={voice.src} />;
    }
    render(<Preview />);
    expect(screen.getByTestId('voice').getAttribute('src')).toBe('blob:my-recording');
    expect(sign).not.toHaveBeenCalled();
  });

  it('renews a refused link once and never uses a photo as an audio source', async () => {
    const key = 'media/me/matching/old-voice';
    const sign = vi.spyOn(ProfileApi, 'getDownloadUrl')
      .mockResolvedValueOnce({ downloadUrl: 'https://media.invalid/old', expiresInSeconds: 300 })
      .mockResolvedValueOnce({ downloadUrl: 'https://media.invalid/fresh', expiresInSeconds: 300 });
    const read = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));
    function Preview() {
      const voice = useVoiceSource(key);
      return <audio data-testid="voice" src={voice.src} data-failed={voice.failed} />;
    }
    render(<Preview />);
    const player = screen.getByTestId('voice');
    expect(player.hasAttribute('src')).toBe(false);
    await waitFor(() => expect(player.getAttribute('data-failed')).toBe('true'));
    expect(sign).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(2);
    expect(player.hasAttribute('src')).toBe(false);
  });
});
