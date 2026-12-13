import { describe, expect, it } from 'vitest';
import { handleProxyRequest } from '../src/handler';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('GCP Cloud Function Lidl Receipt Proxy handler', () => {
  it('handles CORS preflight OPTIONS and /health cleanly', async () => {
    const preflight = await handleProxyRequest(
      { method: 'OPTIONS', path: '/sync', headers: { origin: 'https://bogdan00.github.io' } },
      { allowedOrigins: ['https://bogdan00.github.io'] },
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers['Access-Control-Allow-Origin']).toBe('https://bogdan00.github.io');

    const health = await handleProxyRequest({
      method: 'GET',
      path: '/health',
      headers: {},
    });
    expect(health.status).toBe(200);
    expect((health.body as { ok: boolean }).ok).toBe(true);
  });

  it('exchanges PKCE authorization code via POST /oauth/exchange', async () => {
    const calls: string[] = [];
    const res = await handleProxyRequest(
      {
        method: 'POST',
        path: '/oauth/exchange',
        headers: {},
        body: { code: 'auth-code-123', codeVerifier: 'verifier-xyz' },
      },
      {
        fetchImpl: async (url) => {
          calls.push(url);
          return jsonResponse({ refresh_token: 'new-refresh-token', expires_in: 3600 });
        },
      },
    );

    expect(res.status).toBe(200);
    expect(calls).toEqual(['https://accounts.lidl.com/connect/token']);
    expect((res.body as { refreshToken: string }).refreshToken).toBe('new-refresh-token');
  });

  it('syncs Lidl Plus mobile tickets incrementally, skipping knownIds and fetching itemized details only for new tickets', async () => {
    const fetchedUrls: string[] = [];
    const res = await handleProxyRequest(
      {
        method: 'POST',
        path: '/sync',
        headers: {},
        body: {
          mode: 'lidl_plus',
          country: 'RO',
          languageCode: 'ro-RO',
          refreshToken: 'rt-1',
          knownIds: ['T-OLD'],
          page: 1,
        },
      },
      {
        fetchImpl: async (url) => {
          fetchedUrls.push(url);
          if (url.includes('/connect/token')) {
            return jsonResponse({ access_token: 'at-1', refresh_token: 'rt-2' });
          }
          if (url.includes('pageNumber=1')) {
            return jsonResponse({
              totalCount: 2,
              size: 25,
              records: [{ id: 'T-NEW' }, { id: 'T-OLD' }],
            });
          }
          if (url.endsWith('/tickets/T-NEW')) {
            return jsonResponse({
              id: 'T-NEW',
              date: '2026-12-07T10:00:00Z',
              totalAmount: 13.38,
              itemsLine: [{ name: 'PILOS LAPTE 3.5% 1L', quantity: 2, currentUnitPrice: 6.69 }],
            });
          }
          return jsonResponse({}, 404);
        },
      },
    );

    expect(res.status).toBe(200);
    const body = res.body as { tickets: Array<{ id: string }>; refreshToken: string; hasMore: boolean };
    expect(body.tickets).toHaveLength(1);
    expect(body.tickets[0].id).toBe('T-NEW');
    expect(body.refreshToken).toBe('rt-2');
    expect(body.hasMore).toBe(false);
    expect(fetchedUrls.some((u) => u.includes('T-OLD'))).toBe(false);
  });

  it('flags Romanian MLA web NATIVE-only (isHtml=false) receipts with actionable diagnostics', async () => {
    const res = await handleProxyRequest(
      {
        method: 'POST',
        path: '/sync',
        headers: {},
        body: {
          mode: 'mla_cookie',
          country: 'RO',
          languageCode: 'ro-RO',
          cookie: 'authToken=test-session',
          knownIds: [],
          page: 1,
        },
      },
      {
        fetchImpl: async () =>
          jsonResponse({
            page: 1,
            size: 10,
            totalCount: 1,
            items: [
              {
                id: '260001618820261207110634',
                date: '2026-12-07T13:56:57+00:00',
                totalAmount: 110.57,
                articlesCount: 4,
                store: 'RO',
                isHtml: false,
              },
            ],
          }),
      },
    );

    expect(res.status).toBe(200);
    const body = res.body as { nativeOnlyCount: number; diagnostics: string[] };
    expect(body.nativeOnlyCount).toBe(1);
    expect(body.diagnostics[0]).toMatch(/NATIVE-only/i);
  });

  it('enforces X-Proxy-Access-Key with 401 and zero outbound calls when accessKey is configured', async () => {
    let outboundCalls = 0;
    const countingFetch = async () => {
      outboundCalls += 1;
      return jsonResponse({ refresh_token: 'rt-ok', expires_in: 3600 });
    };

    // OPTIONS preflight allows X-Proxy-Access-Key header
    const preflight = await handleProxyRequest(
      { method: 'OPTIONS', path: '/sync', headers: { origin: 'https://bogdan00.github.io' } },
      { accessKey: 'top-secret-key', fetchImpl: countingFetch },
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers['Access-Control-Allow-Headers']).toContain('X-Proxy-Access-Key');

    // /health stays accessible and reports authRequired: true
    const health = await handleProxyRequest(
      { method: 'GET', path: '/health', headers: {} },
      { accessKey: 'top-secret-key', fetchImpl: countingFetch },
    );
    expect(health.status).toBe(200);
    expect((health.body as { authRequired: boolean }).authRequired).toBe(true);

    // Missing key -> 401, 0 outbound calls
    const missing = await handleProxyRequest(
      {
        method: 'POST',
        path: '/oauth/exchange',
        headers: {},
        body: { code: 'abc', codeVerifier: 'xyz' },
      },
      { accessKey: 'top-secret-key', fetchImpl: countingFetch },
    );
    expect(missing.status).toBe(401);
    expect(outboundCalls).toBe(0);

    // Wrong key -> 401, 0 outbound calls
    const wrong = await handleProxyRequest(
      {
        method: 'POST',
        path: '/sync',
        headers: { 'x-proxy-access-key': 'wrong-key' },
        body: { mode: 'lidl_plus', refreshToken: 'rt' },
      },
      { accessKey: 'top-secret-key', fetchImpl: countingFetch },
    );
    expect(wrong.status).toBe(401);
    expect(outboundCalls).toBe(0);

    // Valid key -> 200 and reaches upstream
    const valid = await handleProxyRequest(
      {
        method: 'POST',
        path: '/oauth/exchange',
        headers: { 'X-Proxy-Access-Key': 'top-secret-key' },
        body: { code: 'abc', codeVerifier: 'xyz' },
      },
      { accessKey: 'top-secret-key', fetchImpl: countingFetch },
    );
    expect(valid.status).toBe(200);
    expect(outboundCalls).toBe(1);
  });
});
