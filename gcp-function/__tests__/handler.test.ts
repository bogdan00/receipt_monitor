import { describe, expect, it } from 'vitest';
import { handleProxyRequest } from '../src/handler';
import { resetStoreKeyCacheForTests } from '../src/lidlOffers';
import { HysteresisCircuitBreaker } from '../src/retryPolicy';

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
        fetchImpl: async (url, init) => {
          fetchedUrls.push(url);
          const hdrs = (init?.headers ?? {}) as Record<string, string>;
          if (url.includes('/connect/token')) {
            return jsonResponse({ access_token: 'at-1', refresh_token: 'rt-2' });
          }
          if (url.includes('pageNumber=1')) {
            expect(hdrs.App).toBe('com.lidlplus.app');
            expect(hdrs.Country).toBe('RO');
            expect(hdrs['Accept-Language']).toBe('ro');
            return jsonResponse({
              totalCount: 2,
              size: 25,
              tickets: [{ id: 'T-NEW' }, { id: 'T-OLD' }],
            });
          }
          if (url.endsWith('/api/v3/RO/tickets/T-NEW')) {
            expect(hdrs.App).toBe('com.lidlplus.app');
            expect(hdrs['Accept-Language']).toBe('ro');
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
    expect(fetchedUrls.some((u) => u.includes('/api/v3/RO/tickets/T-NEW'))).toBe(true);
    // Must not issue a wasted v2 detail call when v3 already returned itemsLine
    expect(fetchedUrls.some((u) => u.includes('/api/v2/RO/tickets/T-NEW'))).toBe(false);
  });

  it('falls back to /api/v2 ticket details only when /api/v3 returns summary without items or HTML', async () => {
    const fetchedUrls: string[] = [];
    const res = await handleProxyRequest(
      {
        method: 'POST',
        path: '/sync',
        headers: {},
        body: {
          mode: 'lidl_plus',
          country: 'DE',
          languageCode: 'de-DE',
          refreshToken: 'rt-1',
          knownIds: [],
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
            return jsonResponse({ totalCount: 1, size: 25, tickets: [{ id: 'T-FALLBACK' }] });
          }
          if (url.endsWith('/api/v3/DE/tickets/T-FALLBACK')) {
            return jsonResponse({ id: 'T-FALLBACK', date: '2026-12-07T10:00:00Z', totalAmount: 5.0 });
          }
          if (url.endsWith('/api/v2/DE/tickets/T-FALLBACK')) {
            return jsonResponse({
              id: 'T-FALLBACK',
              date: '2026-12-07T10:00:00Z',
              totalAmount: 5.0,
              itemsLine: [{ name: 'MILCH 1L', quantity: 1, currentUnitPrice: 1.29 }],
            });
          }
          return jsonResponse({}, 404);
        },
      },
    );

    expect(res.status).toBe(200);
    expect(fetchedUrls.some((u) => u.includes('/api/v3/DE/tickets/T-FALLBACK'))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes('/api/v2/DE/tickets/T-FALLBACK'))).toBe(true);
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

  it('enforces X-Proxy-Access-Key with 401 and zero outbound calls across all POST routes', async () => {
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

    // Missing key on /oauth/exchange -> 401, 0 outbound calls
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

    // Missing key on /auth/login -> 401, 0 outbound calls
    const missingLogin = await handleProxyRequest(
      {
        method: 'POST',
        path: '/auth/login',
        headers: {},
        body: { email: 'user@example.com', password: 'secret' },
      },
      { accessKey: 'top-secret-key', fetchImpl: countingFetch },
    );
    expect(missingLogin.status).toBe(401);
    expect(outboundCalls).toBe(0);

    // Missing key on /auth/mfa -> 401, 0 outbound calls
    const missingMfa = await handleProxyRequest(
      {
        method: 'POST',
        path: '/auth/mfa',
        headers: {},
        body: { mfaSession: 'abc', verificationCode: '123456' },
      },
      { accessKey: 'top-secret-key', fetchImpl: countingFetch },
    );
    expect(missingMfa.status).toBe(401);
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

  it('completes stateless headless email/password + 2FA login without storing password in mfaSession', async () => {
    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.startsWith('https://accounts.lidl.com/connect/authorize')) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: '/Account/Login?ReturnUrl=%2Fconnect%2Fauthorize%2Fcallback',
            'Set-Cookie': 'lidl-sso=session1; Path=/',
          },
        });
      }
      if (url.includes('/Account/Login') && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          `<form method="post" id="login-form"><div id="app" app-location="login" app-model='{"CountryCode":"RO"}' app-errors="{}"></div><input type="hidden" name="__RequestVerificationToken" value="csrf-step-1" /></form>`,
          {
            status: 200,
            headers: {
              'Content-Type': 'text/html',
              'Set-Cookie': 'antiforgery=af1; Path=/',
            },
          },
        );
      }
      if (url.includes('/Account/Login') && init?.method === 'POST') {
        const bodyText = String(init.body ?? '');
        expect(bodyText).toContain('Email=alex%40example.com');
        expect(bodyText).toContain('__RequestVerificationToken=csrf-step-1');
        return new Response(null, {
          status: 302,
          headers: {
            Location: '/account/login/verifymfacode',
            'Set-Cookie': 'mfa-step=pending; Path=/',
          },
        });
      }
      if (url.includes('/verifymfacode') && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          `<form method="post" action="/account/login/verifymfacode"><div id="app" app-location="verifymfacode" app-model='{"Method":"phone","ObfuscatedData":"+40***89"}' app-errors="{}"></div><input type="hidden" name="__RequestVerificationToken" value="csrf-mfa-2" /></form>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }
      if (url.includes('/verifymfacode') && init?.method === 'POST') {
        const bodyText = String(init.body ?? '');
        expect(bodyText).toContain('VerificationCode=654321');
        expect(bodyText).toContain('__RequestVerificationToken=csrf-mfa-2');
        return new Response(null, {
          status: 302,
          headers: {
            Location: 'com.lidlplus.app://callback?code=AUTH_CODE_999&state=ok',
          },
        });
      }
      if (url === 'https://accounts.lidl.com/connect/token') {
        const bodyText = String(init?.body ?? '');
        expect(bodyText).toContain('code=AUTH_CODE_999');
        return jsonResponse({ refresh_token: 'rt-mobile-live', expires_in: 3600 });
      }
      return jsonResponse({ error: `unexpected ${url}` }, 404);
    };

    // Step 1: Email + password -> mfa_required
    const step1 = await handleProxyRequest(
      {
        method: 'POST',
        path: '/auth/login',
        headers: {},
        body: {
          email: 'alex@example.com',
          password: 'super-secret-password-999',
          country: 'RO',
        },
      },
      { fetchImpl: mockFetch },
    );

    expect(step1.status).toBe(200);
    const body1 = step1.body as {
      status: string;
      mfaSession: string;
      obfuscatedTarget?: string;
    };
    expect(body1.status).toBe('mfa_required');
    expect(body1.obfuscatedTarget).toBe('+40***89');
    expect(body1.mfaSession.length).toBeGreaterThan(20);
    // Invariant: password MUST NEVER appear inside mfaSession
    const decodedSession = Buffer.from(body1.mfaSession, 'base64url').toString('utf8');
    expect(decodedSession).not.toContain('super-secret-password-999');

    // Step 2: Submit 6-digit verification code -> authenticated with refreshToken
    const step2 = await handleProxyRequest(
      {
        method: 'POST',
        path: '/auth/mfa',
        headers: {},
        body: {
          mfaSession: body1.mfaSession,
          verificationCode: '654321',
        },
      },
      { fetchImpl: mockFetch },
    );

    expect(step2.status).toBe(200);
    const body2 = step2.body as { status: string; refreshToken: string };
    expect(body2.status).toBe('authenticated');
    expect(body2.refreshToken).toBe('rt-mobile-live');
  });

  it('fails closed with 422 captcha_blocked when Lidl returns Akamai/reCAPTCHA block', async () => {
    const blocked = await handleProxyRequest(
      {
        method: 'POST',
        path: '/auth/login',
        headers: {},
        body: {
          email: 'alex@example.com',
          password: 'password123',
          country: 'RO',
        },
      },
      {
        fetchImpl: async () =>
          new Response('<html><body>Access Denied Reference #18.abc123</body></html>', {
            status: 403,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
    );

    expect(blocked.status).toBe(422);
    expect((blocked.body as { status: string }).status).toBe('captcha_blocked');
  });

  it('retries transient 503/network detail failures with exponential backoff and succeeds cleanly', async () => {
    let detailAttempts = 0;
    const sleepCalls: number[] = [];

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
          knownIds: [],
          page: 1,
        },
      },
      {
        retryPolicy: {
          maxAttempts: 3,
          baseDelayMs: 100,
          maxDelayMs: 1000,
          jitterRatio: 0,
          hysteresis: { failureThresholdToOpen: 3, successThresholdToClose: 2, cooldownMs: 500 },
          sleepImpl: async (ms) => {
            sleepCalls.push(ms);
          },
          nowImpl: () => 1_000,
          randomImpl: () => 0.5,
        },
        fetchImpl: async (url) => {
          if (url.includes('/connect/token')) {
            return jsonResponse({ access_token: 'at-1', refresh_token: 'rt-2' });
          }
          if (url.includes('pageNumber=1')) {
            return jsonResponse({
              totalCount: 1,
              size: 25,
              tickets: [{ id: 'T-FLAKY' }],
            });
          }
          if (url.endsWith('/api/v3/RO/tickets/T-FLAKY')) {
            detailAttempts += 1;
            if (detailAttempts === 1) {
              return new Response('Service temporarily unavailable', { status: 503 });
            }
            if (detailAttempts === 2) {
              throw new Error('ECONNRESET');
            }
            return jsonResponse({
              id: 'T-FLAKY',
              date: '2026-12-10T10:00:00Z',
              totalAmount: 6.69,
              itemsLine: [{ name: 'PILOS LAPTE 3.5% 1L', quantity: 1, currentUnitPrice: 6.69 }],
            });
          }
          return jsonResponse({}, 404);
        },
      },
    );

    expect(res.status).toBe(200);
    expect(detailAttempts).toBe(3);
    // Exponential backoff: 100ms then 200ms
    expect(sleepCalls).toEqual([100, 200]);
    const body = res.body as { tickets: Array<{ id: string }>; failedDetailCount: number };
    expect(body.tickets).toHaveLength(1);
    expect(body.tickets[0].id).toBe('T-FLAKY');
    expect(body.failedDetailCount).toBe(0);
  });

  it('enforces asymmetric hysteresis on circuit breaker (3 failures to open, 2 successes to close)', () => {
    const breaker = new HysteresisCircuitBreaker({
      failureThresholdToOpen: 3,
      successThresholdToClose: 2,
      cooldownMs: 1_000,
    });

    expect(breaker.getState(0)).toBe('closed');
    breaker.recordFailure(100);
    breaker.recordFailure(200);
    expect(breaker.getState(200)).toBe('closed');

    // 3rd consecutive failure trips open
    breaker.recordFailure(300);
    expect(breaker.getState(300)).toBe('open');
    expect(breaker.canExecute(1_299)).toBe(false);

    // After cooldown -> half_open
    expect(breaker.canExecute(1_300)).toBe(true);
    expect(breaker.getState(1_300)).toBe('half_open');

    // 1 success is NOT enough to close (hysteresis prevents flapping)
    breaker.recordSuccess();
    expect(breaker.getState(1_350)).toBe('half_open');

    // 2nd consecutive success closes the circuit
    breaker.recordSuccess();
    expect(breaker.getState(1_400)).toBe('closed');

    // Tripping again -> half_open failure immediately re-opens
    breaker.recordFailure(2_000);
    breaker.recordFailure(2_001);
    breaker.recordFailure(2_002);
    expect(breaker.getState(2_002)).toBe('open');
    expect(breaker.canExecute(3_002)).toBe(true);
    breaker.recordFailure(3_010);
    expect(breaker.getState(3_010)).toBe('open');
  });

  it('never silently emits hollow summary-only tickets on persistent detail failure and reports unreadable error streams gracefully', async () => {
    let clock = 1_000;
    const sleepCalls: number[] = [];

    const brokenBodyResponse = {
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      headers: new Headers(),
      text: async () => {
        throw new Error('stream aborted');
      },
    } as unknown as Response;

    const listErrRes = await handleProxyRequest(
      {
        method: 'POST',
        path: '/sync',
        headers: {},
        body: {
          mode: 'lidl_plus',
          country: 'RO',
          refreshToken: 'rt-1',
          knownIds: [],
          page: 1,
        },
      },
      {
        retryPolicy: {
          maxAttempts: 2,
          baseDelayMs: 50,
          jitterRatio: 0,
          hysteresis: { failureThresholdToOpen: 3, successThresholdToClose: 2, cooldownMs: 500 },
          sleepImpl: async (ms) => {
            sleepCalls.push(ms);
            clock += ms;
          },
          nowImpl: () => clock,
          randomImpl: () => 0.5,
        },
        fetchImpl: async (url) => {
          if (url.includes('/connect/token')) {
            return jsonResponse({ access_token: 'at-1', refresh_token: 'rt-2' });
          }
          return brokenBodyResponse;
        },
      },
    );

    // Gracefully reports stream error instead of silently ignoring it
    expect(listErrRes.status).toBe(503);
    expect((listErrRes.body as { error: string }).error).toContain('upstream error body unreadable: stream aborted');

    // Persistent detail failure returns 503 instead of hollow summary-only 200
    const detailFailRes = await handleProxyRequest(
      {
        method: 'POST',
        path: '/sync',
        headers: {},
        body: {
          mode: 'lidl_plus',
          country: 'RO',
          refreshToken: 'rt-1',
          knownIds: [],
          page: 1,
        },
      },
      {
        retryPolicy: {
          maxAttempts: 2,
          baseDelayMs: 50,
          jitterRatio: 0,
          hysteresis: { failureThresholdToOpen: 2, successThresholdToClose: 2, cooldownMs: 500 },
          sleepImpl: async (ms) => {
            clock += ms;
          },
          nowImpl: () => clock,
          randomImpl: () => 0.5,
        },
        fetchImpl: async (url) => {
          if (url.includes('/connect/token')) {
            return jsonResponse({ access_token: 'at-1', refresh_token: 'rt-2' });
          }
          if (url.includes('pageNumber=1')) {
            return jsonResponse({
              totalCount: 1,
              size: 25,
              tickets: [{ id: 'T-DOWN' }],
            });
          }
          return new Response('Upstream overloaded', { status: 503 });
        },
      },
    );

    expect(detailFailRes.status).toBe(503);
    expect((detailFailRes.body as { error: string }).error).toMatch(/Failed to fetch receipt details after retries/i);
  });

  it('POST /classify calls Vertex AI EU gemini-3.5-flash-lite with Metadata token, strict responseSchema, retries 503, and sanitizes categories', async () => {
    let vertexUrlSeen = '';
    let vertexAuthHeader = '';
    const capturedVertexBodies: Array<Record<string, unknown>> = [];
    let metadataFlavorSeen = '';
    let vertexAttempts = 0;

    const res = await handleProxyRequest(
      {
        method: 'POST',
        path: '/classify',
        headers: { 'x-proxy-access-key': 'secret-key' },
        body: {
          items: [
            { id: '0', name: 'Painea Campionilor 450g', unit: 'pcs' },
            { id: '1', name: 'Milbona Branza Gouda Felii', unit: 'pcs' },
            { id: '2', name: 'Kinder Ou Surpriza', unit: 'pcs' },
          ],
        },
      },
      {
        accessKey: 'secret-key',
        vertexAi: {
          projectId: 'receipts-monitor-517018',
          location: 'eu',
          model: 'gemini-3.5-flash-lite',
        },
        retryPolicy: {
          maxAttempts: 2,
          baseDelayMs: 10,
          jitterRatio: 0,
          sleepImpl: async () => {},
          nowImpl: () => 1_000,
          randomImpl: () => 0.5,
        },
        fetchImpl: async (url, init) => {
          if (url.startsWith('http://metadata.google.internal/')) {
            const headers = (init?.headers ?? {}) as Record<string, string>;
            metadataFlavorSeen = headers['Metadata-Flavor'] ?? '';
            return jsonResponse({ access_token: 'gcp-meta-token-123', expires_in: 3600 });
          }
          if (url.includes(':generateContent')) {
            vertexAttempts += 1;
            vertexUrlSeen = url;
            const headers = (init?.headers ?? {}) as Record<string, string>;
            vertexAuthHeader = headers.Authorization ?? '';
            capturedVertexBodies.push(
              JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
            );
            if (vertexAttempts === 1) {
              return new Response('rate limited', { status: 429 });
            }
            return jsonResponse({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          items: [
                            {
                              id: '0',
                              category: 'Bakery',
                              stapleGroup: 'Paine',
                              cleanName: 'Painea Campionilor',
                            },
                            {
                              id: '1',
                              category: 'InvalidHallucinatedCategory',
                              stapleGroup: 'Cascaval / Branza Feliata',
                              cleanName: 'Gouda Felii',
                            },
                            {
                              id: '2',
                              category: 'Snacks & Sweets',
                              stapleGroup: null,
                              cleanName: 'Kinder Ou Surpriza',
                            },
                          ],
                        }),
                      },
                    ],
                  },
                },
              ],
            });
          }
          return jsonResponse({}, 404);
        },
      },
    );

    expect(res.status).toBe(200);
    expect(metadataFlavorSeen).toBe('Google');
    expect(vertexAttempts).toBe(2);
    expect(vertexUrlSeen).toBe(
      'https://aiplatform.eu.rep.googleapis.com/v1/projects/receipts-monitor-517018/locations/eu/publishers/google/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(vertexAuthHeader).toBe('Bearer gcp-meta-token-123');

    const lastVertexBody = capturedVertexBodies[capturedVertexBodies.length - 1];
    const genConfig = (lastVertexBody?.generationConfig ?? {}) as Record<string, unknown>;
    expect(genConfig.responseMimeType).toBe('application/json');
    expect(genConfig.responseSchema).toBeDefined();
    expect((genConfig.thinkingConfig as Record<string, unknown>)?.thinkingLevel).toBe('MINIMAL');
    // Gemini 3.x contract: must NOT send deprecated temperature / topP / topK
    expect(genConfig.temperature).toBeUndefined();
    expect(genConfig.topP).toBeUndefined();
    expect(genConfig.topK).toBeUndefined();

    const body = res.body as {
      model: string;
      location: string;
      items: Array<{ id: string; category: string; stapleGroup: string | null; cleanName: string }>;
    };
    expect(body.model).toBe('gemini-3.5-flash-lite');
    expect(body.location).toBe('eu');
    expect(body.items).toEqual([
      { id: '0', category: 'Bakery', stapleGroup: 'Paine', cleanName: 'Painea Campionilor' },
      // Hallucinated category sanitized to 'Other'
      {
        id: '1',
        category: 'Other',
        stapleGroup: 'Cascaval / Branza Feliata',
        cleanName: 'Gouda Felii',
      },
      {
        id: '2',
        category: 'Snacks & Sweets',
        stapleGroup: null,
        cleanName: 'Kinder Ou Surpriza',
      },
    ]);

    // Unauthorized request without X-Proxy-Access-Key is rejected with 401 before Vertex AI
    const unauth = await handleProxyRequest(
      {
        method: 'POST',
        path: '/classify',
        headers: {},
        body: { items: [{ id: '0', name: 'Paine' }] },
      },
      {
        accessKey: 'secret-key',
        fetchImpl: async () => {
          throw new Error('Should not call upstream on 401');
        },
      },
    );
    expect(unauth.status).toBe(401);

    // HTTP 403 returns actionable IAM setup instructions
    const forbidden = await handleProxyRequest(
      {
        method: 'POST',
        path: '/classify',
        headers: {},
        body: { items: [{ id: '0', name: 'Paine' }] },
      },
      {
        vertexAi: {
          projectId: 'receipts-monitor-517018',
          getAccessToken: async () => 'tok',
        },
        fetchImpl: async () => new Response('Permission denied', { status: 403 }),
      },
    );
    expect(forbidden.status).toBe(503);
    expect((forbidden.body as { error: string }).error).toContain('roles/aiplatform.user');
  });

  it('POST /offers fetches stores v4, weekly offers v4, and personal v4+v1 Lidl Plus coupons with verified headers and cart-wide tagging', async () => {
    resetStoreKeyCacheForTests();
    const seenCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    let storesCallCount = 0;

    const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenCalls.push({ url, headers });

      if (url === 'https://stores.lidlplus.com/api/v4/RO') {
        storesCallCount += 1;
        return jsonResponse([
          { storeKey: 'RO0001', isLidlPlus: false },
          { storeKey: 'RO0088', isLidlPlus: true },
        ]);
      }
      if (url === 'https://offers.lidlplus.com/app/api/v4/RO/RO0088/offers') {
        return jsonResponse({
          offers: [
            {
              id: 'w-1',
              title: 'Cașcaval feliat',
              brand: 'PILOS',
              productIds: ['1234567'],
              packaging: '300 g',
              startValidityDate: '2026-12-14T00:00:00Z',
              endValidityDate: '2026-12-20T23:59:59Z',
              priceBox: {
                discountMessage: '-22%',
                largePartNumeric: 11.49,
                smallPartNumeric: 14.79,
                priceSymbol: 'lei',
              },
            },
          ],
        });
      }
      if (url === 'https://accounts.lidl.com/connect/token') {
        return jsonResponse({ access_token: 'lp-access-1', refresh_token: 'lp-rt-rotated' });
      }
      if (url === 'https://coupons.lidlplus.com/app/api/v4/promotionslist') {
        return jsonResponse({
          sections: [
            {
              name: 'active',
              promotions: [
                {
                  id: 'c-tomato',
                  title: 'Roșii cherry',
                  discount: { title: '20%' },
                  validity: { start: '2026-12-14T00:00:00Z', end: '2026-12-20T23:59:59Z' },
                  isActivated: true,
                  articleIds: ['7654321'],
                },
                {
                  id: 'c-online',
                  title: 'Online Only Promo',
                  isOnlineShop: true,
                  discount: { title: '10%' },
                },
                {
                  id: 'c-apology',
                  title: 'Out of stock apology',
                  apologizeStatus: true,
                  discount: { title: '10%' },
                },
              ],
            },
          ],
        });
      }
      if (url === 'https://coupons.lidlplus.com/app/api/v1/promotionslist') {
        return jsonResponse({
          sections: [
            {
              name: 'active',
              promotions: [
                // Duplicate of v4 coupon -> must be deduplicated
                {
                  id: 'c-tomato',
                  title: 'Roșii cherry',
                  discount: { title: '20%' },
                },
                // Cart-wide voucher
                {
                  id: 'c-cart-20',
                  title: 'Reducere la un bon de cumpărături de min. 250 lei',
                  discount: { title: '20 LEI' },
                  validity: { start: '2026-12-14T00:00:00Z', end: '2026-12-20T23:59:59Z' },
                  isActivated: false,
                },
              ],
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    };

    const res = await handleProxyRequest(
      {
        method: 'POST',
        path: '/offers',
        headers: { 'x-proxy-access-key': 'secret-key' },
        body: { country: 'RO', languageCode: 'ro-RO', refreshToken: 'rt-initial' },
      },
      {
        accessKey: 'secret-key',
        retryPolicy: {
          maxAttempts: 2,
          baseDelayMs: 1,
          jitterRatio: 0,
          sleepImpl: async () => {},
          nowImpl: () => 1_000,
          randomImpl: () => 0.5,
        },
        fetchImpl: fakeFetch,
      },
    );

    expect(res.status).toBe(200);
    const body = res.body as {
      storeKey: string;
      weeklyOfferCount: number;
      couponCount: number;
      refreshToken?: string;
      offers: Array<{
        id: string;
        source: string;
        discountLabel: string;
        discountPercent: number | null;
        isActivated: boolean | null;
        isCartWide: boolean;
      }>;
    };

    expect(body.storeKey).toBe('RO0088');
    expect(body.weeklyOfferCount).toBe(1);
    expect(body.couponCount).toBe(2);
    expect(body.refreshToken).toBe('lp-rt-rotated');
    expect(body.offers.map((o) => o.id)).toEqual(['offer:w-1', 'coupon:c-tomato', 'coupon:c-cart-20']);

    const tomato = body.offers.find((o) => o.id === 'coupon:c-tomato');
    expect(tomato?.discountLabel).toBe('-20%');
    expect(tomato?.isActivated).toBe(true);
    expect(tomato?.isCartWide).toBe(false);

    const cartVoucher = body.offers.find((o) => o.id === 'coupon:c-cart-20');
    expect(cartVoucher?.isCartWide).toBe(true);
    expect(cartVoucher?.isActivated).toBe(false);

    // Assert exact live-verified Lidl Plus mobile headers on coupon endpoints
    const v4Call = seenCalls.find((c) => c.url === 'https://coupons.lidlplus.com/app/api/v4/promotionslist');
    const v1Call = seenCalls.find((c) => c.url === 'https://coupons.lidlplus.com/app/api/v1/promotionslist');
    expect(v4Call).toBeDefined();
    expect(v1Call).toBeDefined();
    for (const call of [v4Call!, v1Call!]) {
      expect(call.headers.Authorization).toBe('Bearer lp-access-1');
      expect(call.headers.Country).toBe('RO');
      expect(call.headers['Accept-Language']).toBe('ro-RO');
      expect(call.headers['store-id']).toBe('RO0088');
      expect(call.headers['action-location']).toBe('app_couponslist');
      expect(call.headers.App).toBe('com.lidlplus.app');
      expect(call.headers['App-Version']).toBe('17.0.5');
      expect(call.headers['Operating-System']).toBe('Android');
    }

    // Second call reuses cached storeKey (no second stores v4 request) and gracefully falls back
    // to weekly offers if personal coupons endpoint fails transiently
    const degraded = await handleProxyRequest(
      {
        method: 'POST',
        path: '/offers',
        headers: { 'x-proxy-access-key': 'secret-key' },
        body: { country: 'RO', refreshToken: 'rt-expired' },
      },
      {
        accessKey: 'secret-key',
        retryPolicy: {
          maxAttempts: 1,
          baseDelayMs: 1,
          jitterRatio: 0,
          sleepImpl: async () => {},
          nowImpl: () => 2_000,
          randomImpl: () => 0.5,
        },
        fetchImpl: async (url) => {
          if (url === 'https://offers.lidlplus.com/app/api/v4/RO/RO0088/offers') {
            return jsonResponse({
              offers: [
                {
                  id: 'w-2',
                  title: 'Lapte integral 3.5%',
                  startValidityDate: '2026-12-14',
                  endValidityDate: '2026-12-20',
                  priceBox: { discountMessage: '-15%', largePartNumeric: 5.49, priceSymbol: 'lei' },
                },
              ],
            });
          }
          if (url === 'https://accounts.lidl.com/connect/token') {
            return new Response('invalid_grant', { status: 400 });
          }
          return jsonResponse({}, 500);
        },
      },
    );

    expect(storesCallCount).toBe(1);
    expect(degraded.status).toBe(200);
    const degradedBody = degraded.body as {
      weeklyOfferCount: number;
      couponCount: number;
      diagnostics: string[];
    };
    expect(degradedBody.weeklyOfferCount).toBe(1);
    expect(degradedBody.couponCount).toBe(0);
    expect(degradedBody.diagnostics.length).toBeGreaterThan(0);

    // Unauthorized request without X-Proxy-Access-Key returns 401 before any upstream call
    const unauth = await handleProxyRequest(
      { method: 'POST', path: '/offers', headers: {}, body: { country: 'RO' } },
      {
        accessKey: 'secret-key',
        fetchImpl: async () => {
          throw new Error('Should not hit upstream on 401');
        },
      },
    );
    expect(unauth.status).toBe(401);
  });
});
