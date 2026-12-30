// Run with a short-lived synthetic gamma fixture, a live pair and Chrome.
// Render the real composer and hook. Inject only the sign-in result. The
// generated SDK sends every turn to gamma, including personal session cleanup.
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { chromium } from 'playwright-core';
import { isGammaFixture, isGammaPhoto } from './gamma-pair.mjs';

const path = process.env.ONEHOOK_GAMMA_TEST_FILE;
const file = path && await stat(path);
assert.ok(file && file.isFile() && file.uid === process.getuid() && (file.mode & 0o077) === 0,
  'Private gamma fixture required');
const { token, match, target, query, feedbackOnly, localLifecycle, userId, expectedDifference, expectPhoto = false } = JSON.parse(await readFile(path, 'utf8'));
const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
assert.ok(isGammaFixture(claims, { match, target, feedbackOnly, localLifecycle, userId }),
  'Use a fresh Gamma fixture for this mode. Connected tests require a verified Mr OneHook Identity pair.');
if (target) assert.ok(query);
if (expectPhoto) assert.ok(target, 'A photo fixture needs a target member');
const screenshot = process.env.ONEHOOK_GAMMA_CAPTURE_DIR;
if (screenshot) assert.ok(target && ((await stat(screenshot)).mode & 0o077) === 0);

const app = `
  import React from 'react';
  import '/src/index.css';
  import { createRoot } from 'react-dom/client';
  import { MrOneHookChatBody } from '/src/features/chat/ChatView';
  import { ToastProvider } from '/src/components/common/Toast';
  import { useMrOneHookChat } from '/src/lib/mr-onehook';
  import { CHAT_WALLPAPERS } from '/src/lib/chat-appearance';
  import { MrOneHookPlan } from 'onehook-mr-onehook-client';
  const scope = location.hash === '#pair' ? {type:'match', matchId:window.fixture.match} : {type:'product'};
  function Conversation() {
    const chat = useMrOneHookChat({userId: window.fixture.userId, scope});
    window.journey = chat;
    return <MrOneHookChatBody chat={chat} wallpaper={CHAT_WALLPAPERS[0]} pro={{
      plan: MrOneHookPlan.FREE, proVisible:true, limits:{maxSessions:1,attachmentsAllowed:false}
    }} scopeType={scope.type === 'product' ? 'product' : 'connection'} />;
  }
  createRoot(document.getElementById('root')).render(<ToastProvider><Conversation /></ToastProvider>);
`;
const server = await createServer({
  configFile: false, logLevel: 'error', appType: 'custom', envFile: false,
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 0, hmr: false, proxy: {
    '^/profile/([^/]+/matching|media/download-url)': { target:'https://api.gamma.onehook.club', changeOrigin:true,
      configure(proxy) { proxy.on('proxyReq', req => req.removeHeader('origin')); } },
    '/api/member/': { target: 'https://chatbot.gamma.onehook.club', changeOrigin: true,
      configure(proxy) { proxy.on('proxyReq', req => req.removeHeader('origin')); } },
  } },
  plugins: [tailwindcss(), {
    name: 'gamma-member', enforce: 'pre',
    configureServer(instance) {
      instance.middlewares.use((req, res, next) => {
        if (req.url !== '/') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end('<div id="root" style="height:100vh; display:flex; flex-direction:column"></div><script type="module" src="/journey.jsx"></script>');
      });
    },
    resolveId(id) { if (id === '/journey.jsx') return id; },
    load(id) { if (id === '/journey.jsx') return app; },
    transform(source, id) {
      if (id.endsWith('/src/api/external-sdk-clients.ts') || id.endsWith('/src/api/sdk-client.ts')) return source
        .replace("const session = await fetchAuthSession();", "const session = {tokens:{idToken:{payload:{sub:window.fixture.userId},toString:()=>window.fixture.token}}};")
        .replace('absolute(chatbotUrl)', 'window.location.origin')
        .replaceAll('${chatbotUrl}/api/member/', '${window.location.origin}/api/member/');
    },
  }],
});
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 430, height: 900 } });
  const capture = async name => {
    if (screenshot) await page.screenshot({path: screenshot + '/web-' + name + '.png'});
  };
  // Keep duplicates so two deliveries of the same skip fail this journey.
  const reactions = [];
  page.setDefaultTimeout(25000);
  const photoLinks = new Set();
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const photo = req.method() === 'GET' && photoLinks.has(url.href) && !req.headers().authorization;
    return url.origin === origin || photo ? route.continue() : route.abort();
  });
  if (target) await page.route(url => url.origin === origin && url.pathname === '/profile/media/download-url', async route => {
    const key = new URL(route.request().url()).searchParams.get('key');
    const response = await route.fetch({ maxRedirects: 0 });
    if (response.ok()) {
      const { downloadUrl } = await response.json();
      if (isGammaPhoto(key, target, downloadUrl)) photoLinks.add(new URL(downloadUrl).href);
    } else console.log('Gamma photo link HTTP', response.status());
    await route.fulfill({ response });
  });
  const receipts = [];
  let lostSkipAck = false;
  await page.route(origin + '/api/member/product-connection-chat/recommendation-events', async route => {
    const events = route.request().postDataJSON().events;
    const response = await route.fetch({ maxRedirects: 0 });
    if (response.ok()) {
      const { acknowledged, applied } = await response.json();
      if (acknowledged) receipts.push({ events, applied });
      if (acknowledged && !lostSkipAck && events.some(event => event.endsWith('.skip'))) {
        lostSkipAck = true; // Commit at Gamma, drop the reply and require a safe retry.
        return route.abort('failed');
      }
    }
    await route.fulfill({ response });
  });
  await page.addInitScript(fixture => { if (location.origin === fixture.origin) window.fixture = fixture; },
    { token, match, userId: claims.sub, origin, target });
  let matchingReads = 0, profileReads = 0;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/product-connection-chat') && request.method() === 'POST') {
      for (const event of request.postDataJSON()?.recommendationEvents || []) reactions.push(event);
    }
    if (path.startsWith('/matching/')) matchingReads++;
    if (/^\/profile\/[^/]+\/matching$/.test(path)) profileReads++;
  });
  page.on('response', response => {
    if (response.url().startsWith(origin + '/api/') && response.status() >= 400) console.log('Gamma HTTP', response.status());
  });
  page.on('pageerror', err => console.error('Browser error', err.name, err.message.replace(/[A-Za-z0-9_-]{30,}/g,'…').slice(0,140)));
  const input = page.getByPlaceholder('Ask Mr.OneHook…');
  const button = name => page.getByRole('button', { name, exact: true });
  async function send(text, action) {
    const count = await page.evaluate(() => window.journey.messages.length);
    const start = performance.now();
    const result = page.waitForResponse(res => res.url().endsWith('/product-connection-chat') && res.request().method() === 'POST');
    if (action) await action();
    else { await input.fill(text); await input.press('Enter'); }
    const response = await result;
    assert.equal(response.status(), 200);
    assert.ok(response.headers()['x-onehook-revision']);
    await page.waitForFunction(n => window.journey.messages.length > n && !window.journey.loading &&
      window.journey.messages.at(-1)?.role === 'assistant', count);
    const turn = await page.evaluate(() => window.journey.messages.at(-1));
    assert.ok(!turn.isError);
    console.log(turn.nextStep?.kind || 'reply', Math.round(performance.now() - start), 'ms');
    return turn;
  }
  for (const pair of (target || feedbackOnly ? [false] : [false, true])) {
    if (pair) await page.goto('about:blank');
    await page.goto(origin + '/' + (pair ? '#pair' : ''));
    await input.waitFor();
    await page.waitForFunction(() => !!window.journey);
    try {
      if (feedbackOnly) {
        const rate = async action => {
          const [res] = await Promise.all([
            page.waitForResponse(r => r.url().endsWith('/feedback') && r.request().method() === 'POST'),
            action(),
          ]);
          assert.equal(res.status(), 200);
          assert.equal((await res.json()).accepted, true);
        };
        await send('Weekly check-in');
        await rate(() => button('Helpful').last().click());
        await button('Add details').last().waitFor();
        await send('Help me apologize');
        await rate(() => button('Not helpful').last().click());
        await button('Add details').last().click();
        await button('Skip').click();
        await button('Add details').last().click();
        await page.getByLabel(/What went wrong/).fill('Synthetic gamma QA. This should be more specific to the request.');
        await rate(() => button('Send details').click());
        await page.getByText('Details sent').waitFor();
        assert.ok((await send('What is a hook?')).content.length > 10);
        assert.ok((await send('I feel lonely')).content.length > 10);
        assert.ok((await send('Plan a date in Kyoto')).content.includes('Kyoto'));
        assert.equal((await send('Find me someone who enjoys icecreams')).nextStep?.kind, 'matches');
        console.log('Gamma feedback, skip, note and specialist journeys passed');
        continue;
      }
      if (target) {
        const reply = await send(query);
        assert.equal(reply.nextStep?.kind, 'matches');
        const cards = reply.nextStep.profiles;
        assert.ok(cards?.length > 0 && cards.length <= 5 && reply.nextStep.viewPass);
        const card = cards.find(item => item.userId === target);
        assert.ok(card);
        assert.equal(profileReads, 0);
        await page.getByRole('region', { name: 'Suggested matches' }).waitFor();
        assert.doesNotMatch(await page.locator('body').innerText(), /\bdiscover\b/i);
        const article = page.getByRole('region', { name: 'Suggested matches' })
          .getByRole('article').nth(cards.indexOf(card));
        if (expectedDifference) {
          assert.equal(card.difference, expectedDifference);
          await article.getByText(expectedDifference, { exact: true }).waitFor({ state: 'visible' });
          assert.equal(cards.filter(item => item.difference).length, 1);
          console.log('Verified one labeled exception', expectedDifference);
        }
        // Set expectPhoto on a seeded member to catch a missing key as well as a broken image.
        if (expectPhoto) assert.ok(card.photoKey, 'Expected a recommendation photo');
        const profileButton = article.getByRole('button', { name: /^View profile for / });
        const opener = card.photoKey ? profileButton.locator('img') : profileButton;
        if (card.photoKey) {
          assert.ok(card.photoKey.startsWith('media/' + target + '/'));
          await opener.waitFor({ state: 'visible' });
          assert.ok(await opener.evaluate(async img => {
            await img.decode();
            const photo = img.getBoundingClientRect();
            const name = img.closest('button').querySelector('strong').getBoundingClientRect();
            return img.naturalWidth > 50 && photo.width > 0 && photo.right <= name.left &&
              photo.top < name.bottom && name.top < photo.bottom;
          }), 'The thumbnail should render to the left of the member name');
        }
        assert.equal(profileReads, 0, 'Rendering cards must not open a profile');
        assert.equal(reactions.length, 0);
        await capture('chat');
        const started = performance.now();
        const [response] = await Promise.all([
          page.waitForResponse(res => new URL(res.url()).pathname === '/profile/' + target + '/matching'),
          opener.click(),
        ]);
        assert.equal(response.status(), 200);
        if (card.photoKey) {
          const profile = await response.json();
          assert.ok(profile.pictures?.[0] === card.photoKey, 'Thumbnail must match the first profile picture');
        }
        await page.getByRole('dialog').getByText(card.displayName, { exact: false }).first().waitFor();
        console.log('Chrome click to authorized profile', Math.round(performance.now()-started), 'ms');
        await page.getByText('Opening profile…').waitFor({ state: 'hidden' });
        assert.equal(await page.getByText('This profile is no longer available.').count(), 0);
        const dialog = page.getByRole('dialog');
        assert.doesNotMatch(await dialog.innerText(), /\bDiscover\b|Like photo|To like, comment|\bPass\b/i);
        // A later gallery photo can finish first. Wait for the primary photo itself.
        const firstPhoto = expectPhoto
          ? dialog.getByRole('button', { name: /'s photo 1 full screen$/ })
          : dialog;
        const rendered = firstPhoto.locator('img[src^="blob:"], img[src^="https://"]').first();
        assert.ok(await rendered.evaluate(async img => {
          await img.decode();
          return img.naturalWidth > 50 && img.naturalHeight > 0;
        }), 'Expected a decoded profile photo');
        await capture('preview');
        assert.ok(await dialog.evaluate(el => {
          const scroller = [...el.querySelectorAll('*')].find(node =>
            getComputedStyle(node).overflowY === 'auto' && node.scrollHeight > node.clientHeight);
          if (!scroller) return false;
          scroller.scrollTop = scroller.scrollHeight;
          const moved = scroller.scrollTop > 0;
          scroller.scrollTop = 0;
          return moved;
        }));
        await page.waitForTimeout(10500);
        await button('Close profile').click();
        await article.getByRole('button', { name: 'Skip', exact: true }).click();
        const skipped = article.getByRole('button', { name: 'Skipped', exact: true });
        await skipped.waitFor();
        assert.ok(await skipped.isDisabled());
        await page.waitForFunction(() =>
          !Object.keys(localStorage).some(key => key.startsWith('onehook.mrOneHook.receipt.')));
        assert.ok(lostSkipAck);
        const applied = action => receipts.filter(batch => batch.events.includes(card.receipt + '.' + action))
          .map(batch => batch.applied);
        assert.deepEqual(applied('open'), [1]);
        assert.deepEqual(applied('dwell'), [1]);
        assert.deepEqual(applied('skip'), [1, 0]);
        console.log('Standalone open, dwell and Skip applied before next turn. Lost Skip acknowledgement retried once without double scoring.');
        const feedback = await send('Not my type');
        assert.ok(!feedback.nextStep?.profiles);
        assert.ok(await skipped.isDisabled(), 'Skip must remain disabled after feedback');
        const actions = reactions.filter(event => event.startsWith(card.receipt + '.'))
          .map(event => event.slice(card.receipt.length + 1));
        assert.deepEqual(actions, ['open', 'dwell', 'skip']);
        assert.equal(profileReads, 1);
        assert.doesNotMatch(await page.locator('body').innerText(), /\bdiscover\b/i);
        await capture('feedback');
        console.log('Profile closed, open/dwell/skip sent, no extra profiles or browser Matching calls');
      } else if (pair) {
        const shared = await send('What do we have in common?');
        assert.ok(/hiking/i.test(shared.content) && /music/i.test(shared.content));
        const intro = await send('', () => button('Give me an icebreaker').click());
        assert.ok(/hiking|music/i.test(intro.content));
      } else {
        await button('Mr OneHook tools').click();
        await button('Find by interest').click();
        await page.getByPlaceholder('Add one or more interests').fill('icecreams');
        const first = await send('', () => page.locator('dialog button[type=submit]').click());
        assert.equal(first.nextStep?.kind, 'matches');
        assert.ok((first.nextStep.profiles?.length ?? 0) <= 5);
        assert.equal(await button('Show profiles').count(), 0);
        const paused = await send('', () => button('Just chat').click());
        assert.ok(!paused.nextStep?.profiles);
        assert.ok(/city or town/.test((await send('Plan a quiet date')).content));
        assert.ok(/Kyoto/.test((await send('Kyoto, Japan')).content));
        assert.ok(/Kyoto/.test((await send('Something cheaper')).content));
        await send('What is a hook?');
        assert.ok(/deletes/.test((await send('What about unhooking?')).content));
        assert.equal((await send('Help me reflect')).nextStep?.kind, 'reflection');
        assert.ok((await send('I felt ignored when they kept checking their phone')).content.length > 20);
      }
    } finally {
      await page.evaluate(async () => {
        const chat = window.journey;
        if (chat?.currentSessionId) await chat.deleteSession(chat.currentSessionId);
      });
    }
  }
  assert.equal(matchingReads, 0, 'Only the conversation service should query Matching');
  console.log('Chrome gamma conversations passed');
} finally {
  await browser?.close();
  await server.close();
}
