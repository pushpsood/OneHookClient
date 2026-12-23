// Android Digital Asset Links. Only the public SHA-256 app signing certificates belong here.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const endpoint = 'https://onehook.club/.well-known/assetlinks.json';
const permission = 'delegate_permission/common.get_login_creds';
const packages = { gamma: 'club.onehook.android.gamma', production: 'club.onehook.android' };

export function fingerprint(value) {
  if (typeof value !== 'string' || !/^(?:[\da-f]{64}|(?:[\da-f]{2}:){31}[\da-f]{2})$/i.test(value)) {
    throw new Error('Provide the 32-byte SHA-256 app signing certificate fingerprint.');
  }
  return value.replaceAll(':', '').toUpperCase().match(/../g).join(':');
}

export function association(digests, stage = 'production') {
  if (!Object.hasOwn(packages, stage)) throw new Error('Unknown Android stage.');
  if (!digests.length) throw new Error('At least one trusted app signing certificate is required.');
  return [{
    relation: [permission],
    target: {
      namespace: 'android_app',
      package_name: packages[stage],
      sha256_cert_fingerprints: [...new Set(digests.map(fingerprint))],
    },
  }];
}

// Gamma has a USB signer and three Play signing certificates. The upload key
// only signs the bundle submitted to Google and cannot authorize credentials.
export function approved() {
  return association([
    '97a52f01efae0b58b1a726d1f6de7d3b08e7342619ae6d93705e21ce29478ceb', // USB
    '718ba902d8619c1814d87a0a4b015f33989e56fd1ef203eccf8f94d6c11c836b', // deployment_cert.der
    'e6cccb69f2c4da9d0ec1019b9052c1291cb5131c05bfa311cc46b696287b0745', // hybrid_classical_cert.der
    '3122cb6867a5f08d85bd7daa3da2d4586d7ca1557b86742c171940bf4e7dea7d', // hybrid_pqc_cert.der
  ], 'gamma');
}

export async function verify(response, expected = approved()) {
  if (response.status !== 200 || response.redirected) {
    throw new Error('Expected a direct HTTP 200 response. Received ' + response.status);
  }
  if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error('Expected application/json');
  }
  if (!isDeepStrictEqual(await response.json(), expected)) {
    throw new Error('Unexpected Digital Asset Links. Check the packages, permissions and signing keys.');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [operation, ...args] = process.argv.slice(2);
  if (operation === 'generate' && !args.length) {
    console.log(JSON.stringify(approved(), null, 2));
  } else if (operation === 'check' && !args.length) {
    await verify(await fetch(endpoint, { redirect: 'manual', signal: AbortSignal.timeout(10000) }));
    console.log('Verified ' + endpoint);
  } else if (operation === 'validate' && args.length === 1) {
    const file = JSON.parse(await readFile(args[0], 'utf8'));
    await verify(Response.json(file));
    console.log('Verified ' + args[0]);
  } else {
    throw new Error('Use generate, validate <file> or check.');
  }
}
