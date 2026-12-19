// Read-only production smoke test. Never submits an AI question or signs in.
import assert from 'node:assert/strict';

const origin = 'https://mr.onehook.club/';
const get = (url) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });

const root = await get(origin);
assert.equal(root.status, 200);
assert.match(root.headers.get('content-type'), /^text\/html/);
const html = await root.text();
assert.ok(html.includes('<link rel="canonical" href="' + origin + '"'));
assert.ok(html.includes('Mr.OneHook') && html.includes('Ask me about OneHook'));
for (const path of [
  '/hello.webp',
  '/invitation.webp',
  '/inter.woff2',
  ...Array.from(html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g), (match) => match[1]),
]) {
  const result = await get(new URL(path, origin));
  assert.equal(result.status, 200, path);
  await result.body.cancel();
}

for (const host of ['onehook.club', 'www.onehook.club']) {
  for (const path of ['/onehook', '/onehook/']) {
    const response = await get('https://' + host + path + '?ref=hello%20world&tag=a&tag=b');
    assert.equal(response.status, 301);
    const url = new URL(response.headers.get('location'));
    assert.equal(url.searchParams.get('ref'), 'hello world');
    assert.deepEqual(url.searchParams.getAll('tag'), ['a', 'b']);
    url.search = '';
    assert.equal(url.href, origin);
  }
}
console.log('Mr.OneHook HTML, assets and redirects passed.');
