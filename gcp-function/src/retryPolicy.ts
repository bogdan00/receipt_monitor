/**
 * Retry with Exponential Backoff, Jitter & Hysteresis Circuit Breaker
 * for upstream Lidl API requests in the stateless GCP Cloud Function.
 *
 * Design:
 * - Never swallows errors silently: upstream body-read and JSON-parse failures
 *   are converted into explicit structured error details.
 * - Retries only transient/retryable failures (408, 429, 5xx, network/timeout).
 * - Uses asymmetric hysteresis thresholds (`failureThresholdToOpen = 3`,
 *   `successThresholdToClose = 2`) so intermittent upstream glitches do not
 *   rapidly flap the circuit open/closed or hammer a rate-limiting Lidl API.
 */

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface HysteresisConfig {
  /** Consecutive retryable failures needed to trip closed -> open. */
  failureThresholdToOpen: number;
  /** Consecutive successes needed in half_open to recover -> closed (hysteresis). */
  successThresholdToClose: number;
  /** Cooldown before an open circuit allows half_open probes. */
  cooldownMs: number;
}

export interface RetryPolicyConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
  hysteresis: HysteresisConfig;
  sleepImpl: (ms: number) => Promise<void>;
  nowImpl: () => number;
  randomImpl: () => number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicyConfig = {
  maxAttempts: 3,
  baseDelayMs: 250,
  maxDelayMs: 2_500,
  jitterRatio: 0.25,
  hysteresis: {
    failureThresholdToOpen: 3,
    successThresholdToClose: 2,
    cooldownMs: 1_500,
  },
  sleepImpl: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowImpl: () => Date.now(),
  randomImpl: () => Math.random(),
};

export function resolveRetryPolicy(
  overrides?: Partial<Omit<RetryPolicyConfig, 'hysteresis'>> & {
    hysteresis?: Partial<HysteresisConfig>;
  },
): RetryPolicyConfig {
  return {
    ...DEFAULT_RETRY_POLICY,
    ...overrides,
    hysteresis: {
      ...DEFAULT_RETRY_POLICY.hysteresis,
      ...(overrides?.hysteresis ?? {}),
    },
  };
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function parseRetryAfterMs(
  headerValue: string | null,
  nowMs: number,
  maxDelayMs: number,
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(maxDelayMs, seconds * 1000);
    }
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, Math.min(maxDelayMs, parsedDate - nowMs));
  }
  return null;
}

/**
 * Explicitly reads and sanitizes an upstream error body without ever swallowing
 * body-stream or JSON-parse failures.
 */
export async function readUpstreamErrorDetail(res: Response): Promise<string> {
  let rawText: string;
  try {
    rawText = await res.text();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return `upstream error body unreadable: ${reason}`;
  }

  const trimmed = rawText.replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return res.statusText ? res.statusText.trim() : 'empty response body';
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error_description?: unknown;
        error?: unknown;
        message?: unknown;
      };
      const candidate =
        (typeof parsed.error_description === 'string' && parsed.error_description.trim()) ||
        (typeof parsed.error === 'string' && parsed.error.trim()) ||
        (typeof parsed.message === 'string' && parsed.message.trim()) ||
        '';
      if (candidate) {
        return candidate.slice(0, 160);
      }
    } catch {
      // Fall through to sanitized plain-text snippet if response was truncated/non-JSON
    }
  }

  return trimmed.slice(0, 160);
}

/**
 * Parses a JSON Response body explicitly, returning a descriptive error instead of
 * throwing an unhandled SyntaxError or stream read failure.
 */
export async function parseJsonBodySafe<T>(
  res: Response,
  label: string,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  let rawText: string;
  try {
    rawText = await res.text();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `${label} response stream failed: ${reason}` };
  }

  try {
    return { ok: true, data: JSON.parse(rawText) as T };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `${label} returned malformed JSON: ${reason}` };
  }
}

export class HysteresisCircuitBreaker {
  private state: CircuitState = 'closed';
  private consecutiveFailures = 0;
  private halfOpenSuccesses = 0;
  private openedAtMs = 0;

  constructor(private readonly config: HysteresisConfig) {}

  getState(nowMs?: number): CircuitState {
    if (
      this.state === 'open' &&
      nowMs !== undefined &&
      nowMs - this.openedAtMs >= this.config.cooldownMs
    ) {
      this.state = 'half_open';
      this.halfOpenSuccesses = 0;
    }
    return this.state;
  }

  canExecute(nowMs: number): boolean {
    const current = this.getState(nowMs);
    return current === 'closed' || current === 'half_open';
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    if (this.state === 'half_open') {
      this.halfOpenSuccesses += 1;
      if (this.halfOpenSuccesses >= this.config.successThresholdToClose) {
        this.state = 'closed';
        this.halfOpenSuccesses = 0;
      }
    }
  }

  recordFailure(nowMs: number): void {
    this.halfOpenSuccesses = 0;
    this.consecutiveFailures += 1;
    if (
      this.state === 'half_open' ||
      this.consecutiveFailures >= this.config.failureThresholdToOpen
    ) {
      this.state = 'open';
      this.openedAtMs = nowMs;
    }
  }
}

export type RetryOutcome =
  | { ok: true; response: Response; attempts: number }
  | {
      ok: false;
      attempts: number;
      retryable: boolean;
      circuitOpen: boolean;
      response?: Response;
      error: string;
    };

export async function executeWithRetryAndHysteresis(
  operation: () => Promise<Response>,
  breaker: HysteresisCircuitBreaker,
  policy: RetryPolicyConfig,
  label: string,
): Promise<RetryOutcome> {
  const maxAttempts = Math.max(1, policy.maxAttempts);
  let lastError = `${label} failed`;
  let lastResponse: Response | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const now = policy.nowImpl();
    if (!breaker.canExecute(now)) {
      return {
        ok: false,
        attempts: attempt - 1,
        retryable: true,
        circuitOpen: true,
        response: lastResponse,
        error: `${label} paused by circuit breaker after repeated upstream errors.`,
      };
    }

    let res: Response;
    try {
      res = await operation();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = `${label} network/timeout error: ${msg}`;
      breaker.recordFailure(policy.nowImpl());

      if (attempt < maxAttempts && breaker.canExecute(policy.nowImpl())) {
        const expDelay = Math.min(
          policy.maxDelayMs,
          policy.baseDelayMs * Math.pow(2, attempt - 1),
        );
        const jitterFactor = 1 + (policy.randomImpl() * 2 - 1) * policy.jitterRatio;
        const delayMs = Math.max(0, Math.round(expDelay * jitterFactor));
        if (delayMs > 0) await policy.sleepImpl(delayMs);
        continue;
      }

      return {
        ok: false,
        attempts: attempt,
        retryable: true,
        circuitOpen: breaker.getState(policy.nowImpl()) === 'open',
        error: lastError,
      };
    }

    lastResponse = res;

    if (res.ok) {
      breaker.recordSuccess();
      return { ok: true, response: res, attempts: attempt };
    }

    if (!isRetryableHttpStatus(res.status)) {
      const detail = await readUpstreamErrorDetail(res);
      return {
        ok: false,
        attempts: attempt,
        retryable: false,
        circuitOpen: false,
        response: res,
        error: `${label} returned HTTP ${res.status} (${detail})`,
      };
    }

    // Retryable HTTP status (408, 429, 5xx)
    const detail = await readUpstreamErrorDetail(res);
    lastError = `${label} returned HTTP ${res.status} (${detail})`;
    breaker.recordFailure(policy.nowImpl());

    if (attempt < maxAttempts && breaker.canExecute(policy.nowImpl())) {
      const retryAfter = parseRetryAfterMs(
        res.headers.get('retry-after'),
        policy.nowImpl(),
        policy.maxDelayMs,
      );
      const expDelay = Math.min(
        policy.maxDelayMs,
        policy.baseDelayMs * Math.pow(2, attempt - 1),
      );
      const jitterFactor = 1 + (policy.randomImpl() * 2 - 1) * policy.jitterRatio;
      const delayMs = retryAfter ?? Math.max(0, Math.round(expDelay * jitterFactor));
      if (delayMs > 0) await policy.sleepImpl(delayMs);
      continue;
    }

    return {
      ok: false,
      attempts: attempt,
      retryable: true,
      circuitOpen: breaker.getState(policy.nowImpl()) === 'open',
      response: res,
      error: lastError,
    };
  }

  return {
    ok: false,
    attempts: maxAttempts,
    retryable: true,
    circuitOpen: breaker.getState(policy.nowImpl()) === 'open',
    response: lastResponse,
    error: lastError,
  };
}
