import { expect, it, vi } from 'vitest';
import { MatchingApi } from '../api/matching';
import { API_OPERATIONS } from '../lib/analytics/generated/apiManifest';

it('keeps concurrent Discover search topics out of the URL and the regular feed', async () => {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
    requests.push(request.clone());
    return new Response(JSON.stringify({ candidates: [], algorithm: 'test', category: 'ALL', count: 0, availableCategories: ['ALL'] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }));
  try {
    await Promise.all([MatchingApi.discover(10, 20, 'ALL', ['ice cream']), MatchingApi.discover(10, 20)]);
    const route = API_OPERATIONS.find(op => op.operationId === 'SearchDiscover')!;
    expect(requests).toHaveLength(2);
    const search = requests.find(req => req.method === route.method)!;
    expect(new URL(search.url).pathname).toBe(route.path);
    expect(new URL(search.url).search).toBe('');
    expect(await search.json()).toEqual({ lat: 10, lon: 20, topics: ['ice cream'] });
    const regular = requests.find(req => req.method === 'GET')!;
    expect(Number(new URL(regular.url).searchParams.get('lat'))).toBe(10);
    expect(regular.body).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
