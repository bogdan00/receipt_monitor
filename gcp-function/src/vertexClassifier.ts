/**
 * Stateless Vertex AI Gemini Product Classifier (`POST /classify`, ADR-01 / ADR-03).
 *
 * Uses Google Cloud's Compute Metadata Server OAuth2 token (zero API keys to manage)
 * to invoke Gemini 3.5 Flash-Lite on Vertex AI (`eu` multi-region by default) with
 * strict JSON `responseSchema` and `thinkingLevel: MINIMAL`.
 *
 * Privacy invariant: accepts ONLY anonymized `{ id, name, unit }` product labels —
 * never barcodes, prices, receipt dates, store locations, or user credentials.
 */

import {
  executeWithRetryAndHysteresis,
  HysteresisCircuitBreaker,
  parseJsonBodySafe,
  type RetryPolicyConfig,
} from './retryPolicy.js';

export const ALLOWED_PRODUCT_CATEGORIES = [
  'Dairy',
  'Eggs',
  'Bakery',
  'Produce',
  'Meat & Fish',
  'Beverages',
  'Pantry',
  'Household',
  'Personal Care',
  'Snacks & Sweets',
  'Other',
] as const;

export type AllowedProductCategory = (typeof ALLOWED_PRODUCT_CATEGORIES)[number];

const ALLOWED_CATEGORY_SET = new Set<string>(ALLOWED_PRODUCT_CATEGORIES);

export const MAX_CLASSIFY_BATCH_SIZE = 80;
export const MAX_PRODUCT_NAME_LENGTH = 120;
export const DEFAULT_VERTEX_LOCATION = 'eu';
export const DEFAULT_VERTEX_MODEL = 'gemini-3.5-flash-lite';
export const CLASSIFIER_SCHEMA_VERSION = 1;

const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const METADATA_PROJECT_URL =
  'http://metadata.google.internal/computeMetadata/v1/project/project-id';

export interface ClassifyItemInput {
  id: string;
  name: string;
  unit?: string;
}

export interface ClassifiedItemOutput {
  id: string;
  category: AllowedProductCategory;
  stapleGroup: string | null;
  cleanName: string;
}

export interface VertexClassifierConfig {
  projectId?: string;
  location?: string;
  model?: string;
  timeoutMs: number;
  retryPolicy: RetryPolicyConfig;
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  /** Injectable token provider for unit tests; defaults to GCP Compute Metadata Server */
  getAccessToken?: () => Promise<string>;
}

interface CachedMetadataToken {
  accessToken: string;
  expiresAtMs: number;
}

let cachedToken: CachedMetadataToken | null = null;

/** Resets in-memory metadata token cache (for unit tests). */
export function resetMetadataTokenCacheForTests(): void {
  cachedToken = null;
}

/**
 * Builds the official Vertex AI `generateContent` REST URL for `eu`/`us` multi-regions,
 * `global`, or single-region locations.
 */
export function buildVertexAiGenerateContentUrl(
  projectId: string,
  location: string,
  model: string,
): string {
  const loc = location.trim().toLowerCase() || DEFAULT_VERTEX_LOCATION;
  const safeProject = encodeURIComponent(projectId.trim());
  const safeModel = encodeURIComponent(model.trim() || DEFAULT_VERTEX_MODEL);

  let host: string;
  if (loc === 'global') {
    host = 'aiplatform.googleapis.com';
  } else if (loc === 'eu' || loc === 'us') {
    host = `aiplatform.${loc}.rep.googleapis.com`;
  } else {
    host = `${loc}-aiplatform.googleapis.com`;
  }

  return `https://${host}/v1/projects/${safeProject}/locations/${encodeURIComponent(loc)}/publishers/google/models/${safeModel}:generateContent`;
}

async function boundedFetch(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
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

async function fetchMetadataAccessToken(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  timeoutMs: number,
): Promise<string> {
  const now = Date.now();
  if (cachedToken && cachedToken.expiresAtMs - 60_000 > now) {
    return cachedToken.accessToken;
  }

  const res = await boundedFetch(
    fetchImpl,
    METADATA_TOKEN_URL,
    {
      method: 'GET',
      headers: { 'Metadata-Flavor': 'Google' },
    },
    Math.min(timeoutMs, 5_000),
  );

  if (!res.ok) {
    throw new Error(`GCP Metadata Server token request failed with HTTP ${res.status}`);
  }

  const parsed = await parseJsonBodySafe<{ access_token?: string; expires_in?: number }>(
    res,
    'GCP Metadata Server token',
  );
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }

  const token = typeof parsed.data.access_token === 'string' ? parsed.data.access_token.trim() : '';
  if (!token) {
    throw new Error('GCP Metadata Server returned an empty OAuth2 access token.');
  }

  const expiresInSec =
    typeof parsed.data.expires_in === 'number' && Number.isFinite(parsed.data.expires_in)
      ? Math.max(120, parsed.data.expires_in)
      : 1800;

  cachedToken = {
    accessToken: token,
    expiresAtMs: now + expiresInSec * 1000,
  };
  return token;
}

async function resolveProjectId(
  configuredProjectId: string | undefined,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  timeoutMs: number,
): Promise<string> {
  const fromConfig = (configuredProjectId ?? '').trim();
  if (fromConfig) return fromConfig;

  const fromEnv = (process.env.GCP_PROJECT_ID ?? process.env.GOOGLE_CLOUD_PROJECT ?? '').trim();
  if (fromEnv) return fromEnv;

  const res = await boundedFetch(
    fetchImpl,
    METADATA_PROJECT_URL,
    {
      method: 'GET',
      headers: { 'Metadata-Flavor': 'Google' },
    },
    Math.min(timeoutMs, 4_000),
  );
  if (!res.ok) {
    throw new Error(`Unable to determine GCP project ID (metadata HTTP ${res.status}).`);
  }
  const text = (await res.text()).trim();
  if (!text) {
    throw new Error('GCP Metadata Server returned an empty project ID.');
  }
  return text;
}

const SYSTEM_INSTRUCTION = [
  'You are an expert Romanian & European supermarket (Lidl Romania) grocery catalog classifier for a household pantry depletion forecaster.',
  'For each input product (id, name, unit), return:',
  '1. category: MUST be exactly one of: Dairy, Eggs, Bakery, Produce, Meat & Fish, Beverages, Pantry, Household, Personal Care, Snacks & Sweets, Other.',
  '2. stapleGroup: A short, canonical Romanian household staple family title (without brand, pack weight, or flavor noise) ONLY when the item is an interchangeable everyday household staple that should share one pantry depletion timeline across brands/varieties/pack sizes; otherwise null.',
  '3. cleanName: A clean, human-readable product title in Romanian (Title Case, keeping key distinguishing traits like fat % or variety).',
  '',
  'Staple grouping rules (be accurate and consistent):',
  '- Fresh produce varieties of the same staple share one group: "Ardei" (ardei rosu, ardei capia, ardei gras — NOT ardei iute/chili), "Rosii" (rosii, rosii cherry, tomate — NOT sos/bulion/paste), "Mere", "Banane", "Cartofi" (NOT cartofi dulci/chips), "Ceapa", "Castraveti" (NOT murati), "Morcovi", "Avocado", "Portocale", "Mandarine / Clementine", "Lamai", "Struguri", "Pere", "Salata", "Dovlecei", "Ciuperci", "Usturoi", "Capsuni", "Afine", "Zmeura", "Piersici / Nectarine", "Pepene", "Spanac", "Broccoli".',
  '- Eggs of any size/brand/pack (10 Oua M, 30 Oua L, La Provincia Oua, Agroland Oua, Albert 10Oua): category "Eggs", stapleGroup "Oua". NEVER group Kinder chocolate eggs ("Kinder ou"), egg pasta ("Paste cu ou"), or bath bombs ("Bomba baie ou") into "Oua" — those get stapleGroup null.',
  '- Everyday bread loaves (Paine Durum, Paine cu maia, Paine multiseminte, Painea Campionilor, Franzela, Sandwich Toast, Ciabatta): category "Bakery", stapleGroup "Paine". Keep hamburger buns ("Chifle hamburger"), crispbread ("Paine crocanta"), croissants, pastries, pretzels ("Covrig"), and cakes separate (stapleGroup null).',
  '- Deli sliced ham & prosciutto (Sunca pulpa porc, Sunca pui/curcan, Prosciutto Cotto, Jambon): category "Meat & Fish", stapleGroup "Sunca / Prosciutto". Keep salami, sausages, bacon, mortadella, pate, and pizza separate.',
  '- Cheeses: group everyday sliced/semi-hard cheeses (Cascaval, Branza feliata, Gouda, Edam, Cheddar, Emmental) into category "Dairy", stapleGroup "Cascaval / Branza Feliata"; white brined cheeses (Telemea, Feta) into "Telemea / Feta" (NOT "Crema de telemea"); fresh mozzarella/burrata into "Mozzarella"; cream cheese spreads into "Crema de Branza". Keep specialty/baking cheeses (Mascarpone, Ricotta, Camembert, Brie, Parmigiano) separate (stapleGroup null).',
  '- Milk: group regular cow milk by fat/dietary type if clearly different, or use "Lapte" for regular cow milk (keep plant milk like oat/almond separate, e.g., "Lapte Vegetal").',
  '- Other clear everyday staples: "Unt" (butter), "Iaurt" (plain/Greek yogurt, NOT flavored dessert), "Smantana", "Piept de Pui", "Carne Tocata", "Apa Plata" (still water), "Apa Minerala" (sparkling water), "Cafea" (coffee), "Ulei", "Zahar", "Faina", "Orez", "Hartie Igienica", "Prosoape de Hartie".',
  '- One-offs, snacks, sweets, prepared meals, sauces, spices, seasonal non-food, toys, cosmetics, and specialty items MUST have stapleGroup: null so unrelated products are never merged.',
  '- Return exactly one output item per input item using the exact input id.',
].join('\n');

const VERTEX_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING' },
          category: {
            type: 'STRING',
            enum: [...ALLOWED_PRODUCT_CATEGORIES],
          },
          stapleGroup: { type: 'STRING', nullable: true },
          cleanName: { type: 'STRING' },
        },
        required: ['id', 'category', 'stapleGroup', 'cleanName'],
      },
    },
  },
  required: ['items'],
};

function sanitizeCategory(raw: unknown): AllowedProductCategory {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (ALLOWED_CATEGORY_SET.has(trimmed)) {
      return trimmed as AllowedProductCategory;
    }
  }
  return 'Other';
}

function sanitizeStapleGroup(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 48) return null;
  const lower = cleaned.toLowerCase();
  if (lower === 'null' || lower === 'none' || lower === 'n/a' || lower === 'other') {
    return null;
  }
  return cleaned;
}

function sanitizeCleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, MAX_PRODUCT_NAME_LENGTH);
}

export function validateClassifyInputs(rawItems: unknown): {
  ok: true;
  items: ClassifyItemInput[];
} | {
  ok: false;
  error: string;
} {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, error: 'Provide a non-empty items array to classify.' };
  }
  if (rawItems.length > MAX_CLASSIFY_BATCH_SIZE) {
    return {
      ok: false,
      error: `Too many items in one batch (${rawItems.length}). Maximum is ${MAX_CLASSIFY_BATCH_SIZE} items per request.`,
    };
  }

  const sanitized: ClassifyItemInput[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawItems.length; i += 1) {
    const entry = rawItems[i];
    if (typeof entry !== 'object' || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : String(i);
    const name = typeof obj.name === 'string' ? obj.name.replace(/\s+/g, ' ').trim().slice(0, MAX_PRODUCT_NAME_LENGTH) : '';
    if (!name || seenIds.has(id)) continue;
    seenIds.add(id);
    const unit = typeof obj.unit === 'string' ? obj.unit.trim().slice(0, 12) : undefined;
    sanitized.push(unit ? { id, name, unit } : { id, name });
  }

  if (sanitized.length === 0) {
    return { ok: false, error: 'No valid product names found in items array.' };
  }
  return { ok: true, items: sanitized };
}

interface VertexGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
    finishReason?: string;
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

function extractCandidateText(payload: VertexGenerateContentResponse): string {
  const candidates = payload.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return '';
  const parts = candidates[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
}

export async function classifyProductsWithVertexAi(
  items: readonly ClassifyItemInput[],
  config: VertexClassifierConfig,
): Promise<{
  ok: true;
  model: string;
  location: string;
  schemaVersion: number;
  results: ClassifiedItemOutput[];
} | {
  ok: false;
  status: number;
  error: string;
}> {
  const location = (config.location ?? process.env.VERTEX_AI_LOCATION ?? DEFAULT_VERTEX_LOCATION).trim() || DEFAULT_VERTEX_LOCATION;
  const model = (config.model ?? process.env.VERTEX_AI_MODEL ?? DEFAULT_VERTEX_MODEL).trim() || DEFAULT_VERTEX_MODEL;

  let projectId: string;
  try {
    projectId = await resolveProjectId(config.projectId, config.fetchImpl, config.timeoutMs);
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: `Vertex AI project configuration error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let accessToken: string;
  try {
    accessToken = config.getAccessToken
      ? await config.getAccessToken()
      : await fetchMetadataAccessToken(config.fetchImpl, config.timeoutMs);
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: `Vertex AI authentication error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const endpointUrl = buildVertexAiGenerateContentUrl(projectId, location, model);
  const inputById = new Map(items.map((it) => [it.id, it]));

  const requestBody = {
    systemInstruction: {
      parts: [{ text: SYSTEM_INSTRUCTION }],
    },
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `Classify these ${items.length} Lidl Romania receipt product names:\n${JSON.stringify(items)}`,
          },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: VERTEX_RESPONSE_SCHEMA,
      thinkingConfig: { thinkingLevel: 'MINIMAL' },
      maxOutputTokens: 8192,
    },
  };

  const breaker = new HysteresisCircuitBreaker(config.retryPolicy.hysteresis);
  const outcome = await executeWithRetryAndHysteresis(
    () =>
      boundedFetch(
        config.fetchImpl,
        endpointUrl,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(requestBody),
        },
        config.timeoutMs,
      ),
    breaker,
    config.retryPolicy,
    `Vertex AI ${model} (${location})`,
  );

  if (!outcome.ok) {
    const httpStatus = outcome.response?.status;
    if (httpStatus === 403) {
      return {
        ok: false,
        status: 503,
        error:
          'Vertex AI permission denied (HTTP 403). Enable aiplatform.googleapis.com and grant roles/aiplatform.user to the Cloud Function service account.',
      };
    }
    return {
      ok: false,
      status: outcome.retryable ? 503 : 502,
      error: outcome.error,
    };
  }

  const parsedEnvelope = await parseJsonBodySafe<VertexGenerateContentResponse>(
    outcome.response,
    `Vertex AI ${model}`,
  );
  if (!parsedEnvelope.ok) {
    return { ok: false, status: 502, error: parsedEnvelope.error };
  }

  const rawJsonText = extractCandidateText(parsedEnvelope.data);
  if (!rawJsonText) {
    return {
      ok: false,
      status: 502,
      error: 'Vertex AI returned an empty classification response.',
    };
  }

  let structured: { items?: Array<Record<string, unknown>> };
  try {
    structured = JSON.parse(rawJsonText) as { items?: Array<Record<string, unknown>> };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `Vertex AI returned malformed JSON (${err instanceof Error ? err.message : String(err)}).`,
    };
  }

  const rawOutputs = Array.isArray(structured.items) ? structured.items : [];
  const results: ClassifiedItemOutput[] = [];
  const seenOutputIds = new Set<string>();

  for (const row of rawOutputs) {
    if (typeof row !== 'object' || row === null) continue;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    if (!id || seenOutputIds.has(id)) continue;
    const original = inputById.get(id);
    if (!original) continue;

    seenOutputIds.add(id);
    results.push({
      id,
      category: sanitizeCategory(row.category),
      stapleGroup: sanitizeStapleGroup(row.stapleGroup),
      cleanName: sanitizeCleanName(row.cleanName, original.name),
    });
  }

  return {
    ok: true,
    model,
    location,
    schemaVersion: CLASSIFIER_SCHEMA_VERSION,
    results,
  };
}
