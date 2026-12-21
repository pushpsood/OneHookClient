// Associate response metadata with exactly one SDK output. No cross-request state keyed by URL or member.
const alternates = new WeakMap<object, string>();

export function rememberPhotoLink(output: object, header?: string) {
  if (!header || !('photoSize' in output) || output.photoSize !== 'AVATAR' ||
      !('downloadUrl' in output) || typeof output.downloadUrl !== 'string') return;
  const match = /^<([^<>\s]+)>; rel="alternate"; title="DISCOVERY"$/.exec(header);
  if (!match) return;
  try {
    const avatar = new URL(output.downloadUrl);
    const link = new URL(match[1]);
    if (link.origin === avatar.origin && !link.username && !link.password &&
        avatar.pathname.endsWith('/AVATAR') &&
        link.pathname === avatar.pathname.replace(/AVATAR$/, 'DISCOVERY') &&
        link.searchParams.get('X-Amz-Expires') === '30') {
      alternates.set(output, link.href);
    }
  } catch {
    // Optional hint. A standalone request is always supported.
  }
}

export function takePhotoLink(output: object): string | undefined {
  const url = alternates.get(output);
  alternates.delete(output);
  return url;
}
