/**
 * Stateless Lidl Plus Headless OAuth2 PKCE Login & 2FA Flow (ADR-01).
 *
 * Security & Privacy Invariants:
 * - Zero server-side storage or logging of passwords, cookies, MFA codes, or tokens.
 * - Strictly fails closed (`422 captcha_blocked`) whenever Lidl presents a CAPTCHA,
 *   Akamai/WAF challenge, or interactive browser check — never attempts to bypass gates.
 * - `mfaSession` carries ONLY ephemeral login cookies + PKCE codeVerifier + form metadata
 *   (NEVER the user's password) back to the browser between Step 1 and Step 2.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { ProxyFetchFn, ProxyHttpResponse } from './handler.js';

const LIDL_ACCOUNTS_ORIGIN = 'https://accounts.lidl.com';
const LIDL_AUTHORIZE_URL = `${LIDL_ACCOUNTS_ORIGIN}/connect/authorize`;
const LIDL_TOKEN_URL = `${LIDL_ACCOUNTS_ORIGIN}/connect/token`;
const LIDL_NATIVE_CLIENT_ID = 'LidlPlusNativeClient';
const LIDL_NATIVE_BASIC_AUTH = 'Basic TGlkbFBsdXNOYXRpdmVDbGllbnQ6c2VjcmV0';
const LIDL_REDIRECT_URI = 'com.lidlplus.app://callback';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

interface EphemeralMfaSession {
  cookies: Record<string, string>;
  actionUrl: string;
  refererUrl: string;
  csrfToken: string;
  codeVerifier: string;
  hiddenFields: Record<string, string>;
  method?: string;
  country: string;
  languageCode: string;
}

class RequestCookieJar {
  private readonly store = new Map<string, string>();

  constructor(initial?: Record<string, string>) {
    if (initial) {
      for (const [k, v] of Object.entries(initial)) {
        if (k && typeof v === 'string') {
          this.store.set(k, v);
        }
      }
    }
  }

  absorb(headers: Headers): void {
    const rawList: string[] = [];
    if (typeof headers.getSetCookie === 'function') {
      rawList.push(...headers.getSetCookie());
    }
    if (rawList.length === 0) {
      const combined = headers.get('set-cookie');
      if (combined) {
        // Split comma-delimited Set-Cookie headers while preserving Expires=Day, DD ... dates
        rawList.push(...combined.split(/,(?=\s*[^;=,\s]+=)/g));
      }
    }

    for (const raw of rawList) {
      const firstSegment = raw.split(';')[0]?.trim();
      if (!firstSegment) continue;
      const eqIdx = firstSegment.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = firstSegment.slice(0, eqIdx).trim();
      const value = firstSegment.slice(eqIdx + 1).trim();
      if (name) {
        this.store.set(name, value);
      }
    }
  }

  toHeader(): string {
    return Array.from(this.store.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  toRecord(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.store.entries()) {
      out[k] = v;
    }
    return out;
  }
}

async function boundedFetch(
  fetchImpl: ProxyFetchFn,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractHiddenInputs(html: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const inputRegex = /<input\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = inputRegex.exec(html)) !== null) {
    const tag = match[0];
    if (!/\btype\s*=\s*["']?hidden["']?/i.test(tag)) continue;
    const nameMatch = tag.match(/\bname\s*=\s*["']([^"']+)["']/i);
    if (!nameMatch) continue;
    const valMatch = tag.match(/\bvalue\s*=\s*["']([^"']*)["']/i);
    fields[nameMatch[1]] = valMatch ? decodeHtmlEntities(valMatch[1]) : '';
  }
  return fields;
}

function extractFormAction(html: string, currentUrl: string): string {
  const formMatch = html.match(/<form\b[^>]*\baction\s*=\s*["']([^"']*)["']/i);
  if (!formMatch || !formMatch[1].trim()) {
    return currentUrl;
  }
  const rawAction = decodeHtmlEntities(formMatch[1].trim());
  try {
    return new URL(rawAction, currentUrl).toString();
  } catch {
    return currentUrl;
  }
}

function extractJsonAttribute(html: string, attrName: string): Record<string, unknown> | null {
  const doubleQuoted = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i');
  const singleQuoted = new RegExp(`\\b${attrName}\\s*=\\s*'([^']*)'`, 'i');
  const m = html.match(doubleQuoted) ?? html.match(singleQuoted);
  if (!m) return null;
  try {
    const decoded = decodeHtmlEntities(m[1]);
    const parsed = JSON.parse(decoded) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractAppErrorMessage(
  html: string,
  appErrors: Record<string, unknown> | null,
): string | null {
  if (appErrors) {
    const values = Object.values(appErrors)
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .map((v) => (typeof v === 'string' ? v.trim() : ''))
      .filter(Boolean);
    if (values.length > 0) {
      return values.join(' ');
    }
  }
  const errEl = html.match(/class=["'][^"']*input-error-message[^"']*["'][^>]*>([^<]+)</i);
  if (errEl && errEl[1].trim()) {
    return decodeHtmlEntities(errEl[1].trim());
  }
  return null;
}

function isCaptchaOrBotChallenge(
  status: number,
  html: string,
  errorText: string | null,
): boolean {
  if (status === 403 || status === 429) return true;
  const combined = `${errorText ?? ''}\n${html}`.toLowerCase();
  if (
    /access denied|akamai|bot\s+protection|security\s+check|reference\s*#[\d.a-f]+/i.test(combined)
  ) {
    return true;
  }
  if (errorText && /captcha|recaptcha|robot|human|too many/i.test(errorText)) {
    return true;
  }
  if (
    /<div[^>]+class=["'][^"']*g-recaptcha[^"']*["']/i.test(html) &&
    !/<form[^>]+id=["']login-form["']/i.test(html)
  ) {
    return true;
  }
  return false;
}

function isMfaPage(
  url: string,
  html: string,
  appModel: Record<string, unknown> | null,
): boolean {
  const lowerUrl = url.toLowerCase();
  if (
    lowerUrl.includes('/mfa') ||
    lowerUrl.includes('verifymfa') ||
    lowerUrl.includes('sendmfa') ||
    lowerUrl.includes('twofactor') ||
    lowerUrl.includes('/verify')
  ) {
    return true;
  }
  const locMatch = html.match(/\bapp-location\s*=\s*["']([^"']+)["']/i);
  const appLoc = locMatch?.[1]?.toLowerCase() ?? '';
  if (appLoc.includes('mfa') || appLoc.includes('verify') || appLoc.includes('otp')) {
    return true;
  }
  if (/name=["']VerificationCode["']/i.test(html)) {
    return true;
  }
  if (
    appModel &&
    (appModel.ObfuscatedData ||
      appModel.ObfuscatedEmail ||
      appModel.ObfuscatedPhone ||
      appModel.Method ||
      appModel.OtpMethod)
  ) {
    return true;
  }
  return false;
}

function encodeMfaSession(session: EphemeralMfaSession): string {
  return Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
}

function decodeMfaSession(token: string): EphemeralMfaSession | null {
  try {
    const raw = Buffer.from(token, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as Partial<EphemeralMfaSession>;
    if (
      !parsed ||
      typeof parsed.actionUrl !== 'string' ||
      !parsed.actionUrl.startsWith('https://accounts.lidl.com') ||
      typeof parsed.codeVerifier !== 'string' ||
      !parsed.codeVerifier ||
      typeof parsed.cookies !== 'object' ||
      parsed.cookies === null
    ) {
      return null;
    }
    return {
      cookies: parsed.cookies as Record<string, string>,
      actionUrl: parsed.actionUrl,
      refererUrl:
        typeof parsed.refererUrl === 'string' && parsed.refererUrl
          ? parsed.refererUrl
          : parsed.actionUrl,
      csrfToken: typeof parsed.csrfToken === 'string' ? parsed.csrfToken : '',
      codeVerifier: parsed.codeVerifier,
      hiddenFields:
        typeof parsed.hiddenFields === 'object' && parsed.hiddenFields !== null
          ? (parsed.hiddenFields as Record<string, string>)
          : {},
      method: typeof parsed.method === 'string' ? parsed.method : undefined,
      country: typeof parsed.country === 'string' ? parsed.country : 'RO',
      languageCode: typeof parsed.languageCode === 'string' ? parsed.languageCode : 'ro-RO',
    };
  } catch {
    return null;
  }
}

function extractCallbackCode(location: string): string | null {
  if (!location.toLowerCase().startsWith('com.lidlplus.app://')) return null;
  const match = location.match(/[?&]code=([^&\s#]+)/i);
  return match ? decodeURIComponent(match[1]) : null;
}

type RedirectFollowResult =
  | { kind: 'callback_code'; code: string }
  | { kind: 'response'; url: string; response: Response };

async function followRedirects(
  fetchImpl: ProxyFetchFn,
  jar: RequestCookieJar,
  initialUrl: string,
  initialInit: {
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
  },
  timeoutMs: number,
): Promise<RedirectFollowResult> {
  let currentUrl = initialUrl;
  let method: 'GET' | 'POST' = initialInit.method;
  let body: string | undefined = initialInit.body;
  let headers: Record<string, string> = { ...initialInit.headers };

  for (let hop = 0; hop < 10; hop += 1) {
    const cookieHeader = jar.toHeader();
    const reqHeaders: Record<string, string> = { ...headers };
    if (cookieHeader) {
      reqHeaders.Cookie = cookieHeader;
    }

    const res = await boundedFetch(
      fetchImpl,
      currentUrl,
      {
        method,
        headers: reqHeaders,
        body: method === 'POST' ? body : undefined,
        redirect: 'manual',
      },
      timeoutMs,
    );
    jar.absorb(res.headers);

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location') ?? '';
      if (!location) {
        return { kind: 'response', url: currentUrl, response: res };
      }
      const code = extractCallbackCode(location);
      if (code) {
        return { kind: 'callback_code', code };
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = nextUrl;
      if (res.status !== 307 && res.status !== 308) {
        method = 'GET';
        body = undefined;
        delete headers['Content-Type'];
        delete headers.Origin;
      }
      continue;
    }

    return { kind: 'response', url: currentUrl, response: res };
  }

  throw new Error('Too many redirects from accounts.lidl.com.');
}

async function exchangeAuthCodeForTokens(
  fetchImpl: ProxyFetchFn,
  cors: Record<string, string>,
  code: string,
  codeVerifier: string,
  timeoutMs: number,
): Promise<ProxyHttpResponse> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: LIDL_REDIRECT_URI,
    code_verifier: codeVerifier,
  });

  const tokenRes = await boundedFetch(
    fetchImpl,
    LIDL_TOKEN_URL,
    {
      method: 'POST',
      headers: {
        Authorization: LIDL_NATIVE_BASIC_AUTH,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    },
    timeoutMs,
  );

  if (!tokenRes.ok) {
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'error',
        error: `Lidl token exchange failed with HTTP ${tokenRes.status}.`,
      },
    };
  }

  const tokenJson = (await tokenRes.json()) as {
    refresh_token?: string;
    expires_in?: number;
  };
  const refreshToken = (tokenJson.refresh_token ?? '').trim();
  if (!refreshToken) {
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'error',
        error: 'Lidl login succeeded but no refresh_token was returned.',
      },
    };
  }

  return {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: {
      status: 'authenticated',
      refreshToken,
      expiresIn: tokenJson.expires_in,
    },
  };
}

export async function handleLidlHeadlessLogin(
  fetchImpl: ProxyFetchFn,
  cors: Record<string, string>,
  opts: {
    email: string;
    password: string;
    country: string;
    languageCode: string;
    timeoutMs: number;
  },
): Promise<ProxyHttpResponse> {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');

  const authParams = new URLSearchParams({
    client_id: LIDL_NATIVE_CLIENT_ID,
    response_type: 'code',
    scope: 'openid profile offline_access lpprofile lpapis',
    redirect_uri: LIDL_REDIRECT_URI,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    Country: opts.country,
    language: opts.languageCode,
    state,
    nonce,
  });

  const jar = new RequestCookieJar();
  const baseHeaders: Record<string, string> = {
    'User-Agent': MOBILE_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': opts.languageCode,
  };

  // Step 1: Load OAuth2 authorize -> login form + antiforgery token
  const initStep = await followRedirects(
    fetchImpl,
    jar,
    `${LIDL_AUTHORIZE_URL}?${authParams.toString()}`,
    { method: 'GET', headers: baseHeaders },
    opts.timeoutMs,
  );

  if (initStep.kind === 'callback_code') {
    return exchangeAuthCodeForTokens(
      fetchImpl,
      cors,
      initStep.code,
      codeVerifier,
      opts.timeoutMs,
    );
  }

  const loginPageUrl = initStep.url;
  const loginHtml = await initStep.response.text();
  const initErrors = extractJsonAttribute(loginHtml, 'app-errors');
  const initErrorText = extractAppErrorMessage(loginHtml, initErrors);

  if (isCaptchaOrBotChallenge(initStep.response.status, loginHtml, initErrorText)) {
    return {
      status: 422,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'captcha_blocked',
        error:
          'Lidl requested a human verification check (reCAPTCHA / bot protection) that cannot be completed automatically.',
      },
    };
  }

  const hiddenInputs = extractHiddenInputs(loginHtml);
  const csrfToken = hiddenInputs.__RequestVerificationToken ?? '';
  if (!csrfToken && !/<form\b/i.test(loginHtml)) {
    return {
      status: 422,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'captcha_blocked',
        error:
          'Lidl did not present a standard sign-in form (interactive browser verification required).',
      },
    };
  }

  // Step 2: Submit credentials using Lidl's 2026 ASP.NET form schema (never persisted/logged)
  const formAction = extractFormAction(loginHtml, loginPageUrl);
  const formBody = new URLSearchParams();
  for (const [k, v] of Object.entries(hiddenInputs)) {
    formBody.set(k, v);
  }

  const identifier = opts.email.trim();
  const isEmail = identifier.includes('@');
  if (isEmail) {
    formBody.set('Email', identifier);
    formBody.set('EmailOrPhone', identifier);
  } else {
    formBody.set('PhoneNumber', identifier);
    formBody.set('PhoneCountryCode', opts.country);
    formBody.set('EmailOrPhone', identifier);
  }
  formBody.set('Password', opts.password);
  formBody.set('RememberMe', 'false');

  const postStep = await followRedirects(
    fetchImpl,
    jar,
    formAction,
    {
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: LIDL_ACCOUNTS_ORIGIN,
        Referer: loginPageUrl,
      },
      body: formBody.toString(),
    },
    opts.timeoutMs,
  );

  if (postStep.kind === 'callback_code') {
    return exchangeAuthCodeForTokens(
      fetchImpl,
      cors,
      postStep.code,
      codeVerifier,
      opts.timeoutMs,
    );
  }

  const afterHtml = await postStep.response.text();
  const afterModel = extractJsonAttribute(afterHtml, 'app-model');
  const afterErrors = extractJsonAttribute(afterHtml, 'app-errors');
  const afterErrorText = extractAppErrorMessage(afterHtml, afterErrors);

  if (isCaptchaOrBotChallenge(postStep.response.status, afterHtml, afterErrorText)) {
    return {
      status: 422,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'captcha_blocked',
        error:
          'Lidl asked for a security verification check (reCAPTCHA) that cannot be completed automatically.',
      },
    };
  }

  if (isMfaPage(postStep.url, afterHtml, afterModel)) {
    const mfaHidden = extractHiddenInputs(afterHtml);
    const mfaCsrf = mfaHidden.__RequestVerificationToken ?? '';
    const mfaAction = extractFormAction(afterHtml, postStep.url);
    let rawMethod = 'email';
    if (typeof afterModel?.Method === 'string' && afterModel.Method) {
      rawMethod = afterModel.Method;
    } else if (typeof afterModel?.ObfuscatedPhone === 'string' && afterModel.ObfuscatedPhone) {
      rawMethod = 'phone';
    }
    const obfuscatedTarget =
      (typeof afterModel?.ObfuscatedData === 'string' && afterModel.ObfuscatedData) ||
      (typeof afterModel?.ObfuscatedPhone === 'string' && afterModel.ObfuscatedPhone) ||
      (typeof afterModel?.ObfuscatedEmail === 'string' && afterModel.ObfuscatedEmail) ||
      undefined;

    const mfaSession = encodeMfaSession({
      cookies: jar.toRecord(),
      actionUrl: mfaAction,
      refererUrl: postStep.url,
      csrfToken: mfaCsrf,
      codeVerifier,
      hiddenFields: mfaHidden,
      method: rawMethod,
      country: opts.country,
      languageCode: opts.languageCode,
    });

    return {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'mfa_required',
        mfaSession,
        channel: rawMethod,
        obfuscatedTarget,
        message: obfuscatedTarget
          ? `Enter the 6-digit verification code Lidl sent to ${obfuscatedTarget}.`
          : 'Enter the 6-digit verification code Lidl sent to your phone or email.',
      },
    };
  }

  if (afterErrorText) {
    return {
      status: 401,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'invalid_credentials',
        error: afterErrorText,
      },
    };
  }

  // If Lidl silently re-rendered the login page without an explicit error,
  // it typically requires interactive JS reCAPTCHA Enterprise verification.
  return {
    status: 422,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: {
      status: 'captcha_blocked',
      error:
        'Lidl requires an interactive browser verification check for this sign-in attempt. Use one of the fallback options below.',
    },
  };
}

export async function handleLidlHeadlessMfa(
  fetchImpl: ProxyFetchFn,
  cors: Record<string, string>,
  opts: {
    mfaSession: string;
    verificationCode: string;
    timeoutMs: number;
  },
): Promise<ProxyHttpResponse> {
  const session = decodeMfaSession(opts.mfaSession);
  if (!session) {
    return {
      status: 400,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'error',
        error: 'Verification session expired or invalid. Please sign in again.',
      },
    };
  }

  const code = opts.verificationCode.trim();
  if (!code) {
    return {
      status: 400,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'invalid_mfa_code',
        error: 'Enter the verification code sent by Lidl.',
      },
    };
  }

  const jar = new RequestCookieJar(session.cookies);
  const formBody = new URLSearchParams();
  for (const [k, v] of Object.entries(session.hiddenFields)) {
    formBody.set(k, v);
  }
  if (session.csrfToken) {
    formBody.set('__RequestVerificationToken', session.csrfToken);
  }
  formBody.set('VerificationCode', code);
  formBody.set('RememberMe', 'false');
  if (session.method) {
    formBody.set('Method', session.method);
  }

  const step = await followRedirects(
    fetchImpl,
    jar,
    session.actionUrl,
    {
      method: 'POST',
      headers: {
        'User-Agent': MOBILE_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': session.languageCode,
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: LIDL_ACCOUNTS_ORIGIN,
        Referer: session.refererUrl,
      },
      body: formBody.toString(),
    },
    opts.timeoutMs,
  );

  if (step.kind === 'callback_code') {
    return exchangeAuthCodeForTokens(
      fetchImpl,
      cors,
      step.code,
      session.codeVerifier,
      opts.timeoutMs,
    );
  }

  const html = await step.response.text();
  const appErrors = extractJsonAttribute(html, 'app-errors');
  const errText = extractAppErrorMessage(html, appErrors);

  if (isCaptchaOrBotChallenge(step.response.status, html, errText)) {
    return {
      status: 422,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        status: 'captcha_blocked',
        error:
          'Lidl requested an interactive security verification check during 2-step verification.',
      },
    };
  }

  return {
    status: 401,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: {
      status: 'invalid_mfa_code',
      error: errText || 'Verification code was rejected by Lidl. Double-check the code and try again.',
    },
  };
}
