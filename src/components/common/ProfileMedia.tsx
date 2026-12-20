import { useState } from 'react';
import { useMediaSrc, usePhoto, type PhotoSize } from '../../utils/media-url';
import { profilePhotoFrame } from '../../utils/photo-transform';

/** Constrain the pixels before applying any lightbox or avatar scaling. */
export function ProfilePhoto({ src, transform, alt, eager, variant = 'DISCOVERY' }: {
  key?: string; src: string; transform?: string; alt: string; eager?: boolean; variant?: PhotoSize;
}) {
  const { url, observe } = usePhoto(src, variant, !eager);
  const [loaded, setLoaded] = useState<{ url: string; aspect: number }>();
  return (
    <span className="relative block w-full aspect-[3/4] overflow-hidden">
      <img ref={observe} key={url} src={url} alt={alt} loading={eager ? 'eager' : 'lazy'} decoding="async"
        className="absolute max-w-none select-none" draggable={false}
        onLoad={({ currentTarget: image }) => {
          setLoaded({ url, aspect: image.naturalWidth / image.naturalHeight });
        }}
        style={profilePhotoFrame(loaded?.url === url ? loaded.aspect : 0, transform)}
      />
    </span>
  );
}

export function ProfileVideo({ src, label }: { key?: string; src: string; label: string }) {
  const url = useMediaSrc(src);
  return (
    <video src={url} controls playsInline autoPlay aria-label={label}
      className="max-w-full max-h-[85dvh]" onClick={event => event.stopPropagation()}
      data-track-exempt="duplicate: use native playback controls inside the tracked media viewer" />
  );
}
