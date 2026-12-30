// This guard catches fixture mistakes locally. The Gamma services verify the JWT.
const issuer = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_7cHT1Kxr6';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** @param {{ match?: string, target?: string, feedbackOnly?: boolean, localLifecycle?: boolean, userId?: string }} fixture */
export function isGammaFixture(claims, fixture, now = Date.now()) {
  const { match, target, feedbackOnly = false } = fixture;
  if (
    claims?.iss !== issuer ||
    claims.token_use !== 'id' ||
    !Number.isFinite(claims.exp) ||
    claims.exp * 1000 <= now
  )
    return false;

  const name = claims['cognito:username'];
  if (typeof name !== 'string' || typeof feedbackOnly !== 'boolean') return false;

  // Explicit standalone checkpoint inside Backend's local disposable-pair journey.
  // The release pair, retained roster and all connected/rating modes remain excluded.
  const localNumber = typeof claims.phone_number === 'string' &&
    /^\+155501078(?:4[3-9]|[5-7][0-9]|8[0-2])$/.test(claims.phone_number);
  const probe = /^zz-matching-probe-[a-f0-9]{20}$/.test(name);
  if (fixture.localLifecycle !== undefined || localNumber) {
    return fixture.localLifecycle === true && match === undefined && !feedbackOnly &&
      typeof target === 'string' && uuid.test(target) && target !== claims.sub &&
      typeof fixture.userId === 'string' && uuid.test(fixture.userId) && fixture.userId === claims.sub &&
      claims.phone_number_verified === true && localNumber && probe;
  }

  // Connected conversations use verified OneHook Identity members. This range
  // is separate from Backend's roster, deletion, release and local E2E pairs.
  if (match !== undefined) {
    return (
      target === undefined &&
      !feedbackOnly &&
      typeof match === 'string' &&
      uuid.test(match) &&
      claims.phone_number_verified === true &&
      typeof claims.phone_number === 'string' &&
      /^\+155501086[0-9]{2}$/.test(claims.phone_number) &&
      /^[0-9a-f]{64}$/.test(name)
    );
  }

  // Keep existing feedback and standalone search owners separate. Never
  // submit feedback or run a search on behalf of a connected test member.
  const qa = /^mr-onehook-qa-[a-f0-9]{26}$/.test(name);
  if (feedbackOnly) return target === undefined && qa;
  return (
    typeof target === 'string' &&
    uuid.test(target) &&
    target !== claims.sub &&
    (qa || probe)
  );
}

// Only admit a URL returned by Gamma for the disposable peer's own gallery.
export function isGammaPhoto(key, target, link) {
  if (typeof key !== 'string' || !uuid.test(target) || !key.startsWith('media/' + target + '/')) return false;
  if (typeof link !== 'string' || !URL.canParse(link)) return false;
  const url = new URL(link);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return false;
  if (url.hostname.endsWith('.s3.ap-south-1.amazonaws.com')) {
    return url.pathname.startsWith('/media/' + target + '/') && url.searchParams.has('X-Amz-Signature');
  }
  return /^[a-z0-9]+\.execute-api\.ap-south-1\.amazonaws\.com$/.test(url.hostname) &&
    url.pathname === '/prod/profile/media/content' && /^\?ticket=[A-Za-z0-9_-]{1,6700}$/.test(url.search);
}
