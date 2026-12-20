import type { ImgHTMLAttributes } from 'react';
import { FALLBACK_PROFILE_IMAGE } from '../../utils/profile-image';
import { usePhoto, type PhotoSize } from '../../utils/media-url';

type MediaImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  /** A profile media value: a private `media/…` object key, a data/blob URL, or a remote URL. */
  src?: string | null;
  variant?: PhotoSize;
};

/**
 * Renders a profile image, resolving private `media/…` object keys into short-lived presigned URLs
 * (the media bucket is not public). Drop-in replacement for `<img src={getOptimizedProfileImageSrc(x)} />`.
 */
export function MediaImage({ src, variant = 'AVATAR', ...rest }: MediaImageProps) {
  const { url: resolved, observe } = usePhoto(src, variant, rest.loading === 'lazy');
  return (
    <img
      ref={observe} src={resolved}
      onError={({ currentTarget }) => {
        if (currentTarget.getAttribute('src') !== FALLBACK_PROFILE_IMAGE) {
          currentTarget.src = FALLBACK_PROFILE_IMAGE;
        }
      }}
      {...rest}
    />
  );
}
