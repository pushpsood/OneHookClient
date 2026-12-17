// Run with a short-lived synthetic gamma fixture, a live pair and Chrome.
// Render the real composer and hook. Inject only the sign-in result. The
// generated SDK sends every turn to gamma, including personal session cleanup.
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

const path = process.env.ONEHOOK_GAMMA_TEST_FILE;
assert.ok(path && ((await stat(path)).mode & 0o077) === 0, 'Private gamma fixture required');
const { token, match, target, lat, lon, query, feedbackOnly } = JSON.parse(await readFile(path, 'utf8'));
const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
assert.ok(/^mr-onehook-qa-[a-f0-9]{26}$/.test(claims['cognito:username']) &&
  claims.iss?.endsWith('/ap-south-1_7cHT1Kxr6') && claims.exp > Date.now() / 1000 && (feedbackOnly === true || /^[a-f0-9-]{36}$/i.test(match ?? target)));
if (target) assert.ok(Number.isFinite(lat) && Number.isFinite(lon) && query);

const app = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { MrOneHookChatBody } from '/src/features/chat/ChatView';
  import { BrowseInterests } from '/src/features/chat/MrOneHookActions';
  import { StateApi } from '/src/api/state';
  import { useAppStore } from '/src/store/app-store';
  import { canDiscover } from '/src/lib/app-mode';
  import { useCandidates } from '/src/hooks/use-api';
  import { useDiscoveryDeck } from '/src/features/discovery/use-discovery-deck';
  import { DiscoveryView } from '/src/features/discovery/DiscoveryView';
  import { ToastProvider } from '/src/components/common/Toast';
  import { useMrOneHookChat } from '/src/lib/mr-onehook';
  import { CHAT_WALLPAPERS } from '/src/lib/chat-appearance';
  import { MrOneHookPlan } from 'onehook-mr-onehook-client';
  const scope = location.hash === '#pair' ? {type:'match', matchId:window.fixture.match} : {type:'product'};
  function Search({topics}) {
    const page = useCandidates({lat:window.fixture.lat,lon:window.fixture.lon}, {enabled:true, topics});
    const {candidate} = useDiscoveryDeck(page.candidates);
    window.firstProfile = candidate?.userId;
    window.firstName = candidate?.displayName;
    return <DiscoveryView candidate={candidate} loading={page.loading} error={page.error}
      topics={topics} onClearTopics={() => window.clearSearch()} onRetry={page.refresh} />;
  }
  function Conversation() {
    const [topics,setTopics] = React.useState(null);
    window.clearSearch = () => setTopics([]);
    const chat = useMrOneHookChat({userId: window.fixture.userId, scope});
    window.journey = chat;
    if (topics) return <Search topics={topics}/>;
    return <BrowseInterests.Provider value={items => {
      window.chosen = items;
      if (window.fixture.target) setTopics(items);
    }}>
      <MrOneHookChatBody chat={chat} wallpaper={CHAT_WALLPAPERS[0]} pro={{
        plan: MrOneHookPlan.FREE, proVisible:true, limits:{maxSessions:1,attachmentsAllowed:false}
      }} scopeType={scope.type === 'product' ? 'product' : 'connection'} />
    </BrowseInterests.Provider>
  }
  if (window.fixture.target) {
    const userState = await StateApi.getUserState(window.fixture.userId);
    if (!canDiscover(userState)) throw new Error('Fixture cannot use Discover');
    useAppStore.setState({ userState });
  }
  createRoot(document.getElementById('root')).render(<ToastProvider><Conversation /></ToastProvider>);
`;
const server = await createServer({
  configFile: false, logLevel: 'error', appType: 'custom', envFile: false,
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 0, hmr: false, proxy: {
    '^/(matching/(discover|roses)|state/[^/]+|profile/[^/]+/matching)$': { target:'https://api.gamma.onehook.club', changeOrigin:true,
      configure(proxy) { proxy.on('proxyReq', req => req.removeHeader('origin')); } },
    '/matching/discover?': { target:'https://api.gamma.onehook.club', changeOrigin:true,
      configure(proxy) { proxy.on('proxyReq', req => req.removeHeader('origin')); } },
    '/api/member/': { target: 'https://chatbot.gamma.onehook.club', changeOrigin: true,
      configure(proxy) { proxy.on('proxyReq', req => req.removeHeader('origin')); } },
  } },
  plugins: [{
    name: 'gamma-member', enforce: 'pre',
    configureServer(instance) {
      instance.middlewares.use((req, res, next) => {
        if (req.url !== '/') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end('<div id="root"></div><script type="module" src="/journey.jsx"></script>');
      });
    },
    resolveId(id) { if (id === '/journey.jsx') return id; },
    load(id) { if (id === '/journey.jsx') return app; },
    transform(source, id) {
      if (id.endsWith('/src/api/external-sdk-clients.ts') || id.endsWith('/src/api/sdk-client.ts')) return source
        .replace("const session = await fetchAuthSession();", "const session = {tokens:{idToken:window.fixture.token}};")
        .replace('absolute(chatbotUrl)', 'window.location.origin')
        .replace('${chatbotUrl}/api/member/', '${window.location.origin}/api/member/');
    },
  }],
});
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(25000);
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(fixture => { if (location.origin === fixture.origin) window.fixture = fixture; },
    { token, match, userId: claims.sub, origin, target, lat, lon });
  page.on('request', request => {
    if (request.url().includes('/matching/discover')) console.log('Discover', request.method());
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
        assert.ok((await send('Find me someone who enjoys icecreams')).nextStep?.topics?.includes('ice cream'));
        console.log('Gamma feedback, skip, note and specialist journeys passed');
        continue;
      }
      if (target) {
        const reply = await send(query);
        assert.ok(reply.nextStep?.topics?.length);
        const show = button('Show profiles');
        await show.waitFor({state: 'visible'});
        const started = performance.now();
        const [response] = await Promise.all([
          page.waitForResponse(res => res.url() === origin + '/matching/discover' && res.request().method() === 'POST'),
          show.click(),
        ]);
        assert.equal(response.status(), 200);
        const deck = await response.json();
        assert.equal(deck.algorithm, 'SemanticSearch-v1');
        assert.ok(deck.candidates[0]?.userId === target && deck.viewPass);
        await page.waitForFunction(() => window.firstProfile === window.fixture.target &&
          window.firstName && document.body.innerText.includes(window.firstName));
        console.log('Chrome click to authorized profile', Math.round(performance.now()-started), 'ms');
        const [reset] = await Promise.all([
          page.waitForResponse(res => new URL(res.url()).pathname === '/matching/discover' && res.request().method() === 'GET'),
          button('Show all profiles').click(),
        ]);
        await button('Show all profiles').waitFor({ state: 'hidden' });
        assert.equal(reset.status(), 200);
      } else if (pair) {
        const shared = await send('What do we have in common?');
        assert.ok(/hiking/i.test(shared.content) && /music/i.test(shared.content));
        const intro = await send('', () => button('Give me an icebreaker').click());
        assert.ok(/hiking|music/i.test(intro.content));
      } else {
        await button('Mr OneHook tools').click();
        await button('Discover by interest').click();
        await page.getByPlaceholder('Add one or more interests').fill('icecreams');
        const first = await send('', () => page.locator('dialog button[type=submit]').click());
        assert.deepEqual(first.nextStep?.topics, ['ice cream']);
        await button('Show profiles').click();
        assert.deepEqual(await page.evaluate(() => window.chosen), ['ice cream']);
        assert.equal((await send('Hiking')).nextStep?.kind, 'refine');
        const both = await send('', () => button('Both').click());
        assert.deepEqual(both.nextStep?.topics, ['ice cream', 'hiking']);
        assert.ok(/unchanged/.test((await send('', () => button('Cancel').click())).content));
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
  console.log('Chrome gamma conversations passed');
} finally {
  await browser?.close();
  await server.close();
}
