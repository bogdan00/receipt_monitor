/**
 * Google Cloud Functions (2nd Gen) HTTP Entrypoint.
 *
 * Deploy with:
 *   cd gcp-function
 *   gcloud functions deploy lidlReceiptProxy \
 *     --gen2 --runtime=nodejs22 --region=europe-west1 \
 *     --source=. --entry-point=lidlReceiptProxy \
 *     --trigger-http --allow-unauthenticated \
 *     --set-env-vars=ALLOWED_ORIGINS=https://<your-user>.github.io
 */

import { handleProxyRequest, type ProxyHttpRequest } from './handler.js';

interface ExpressLikeReq {
  method: string;
  path?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface ExpressLikeRes {
  status: (code: number) => ExpressLikeRes;
  set: (field: string, value: string) => ExpressLikeRes;
  send: (body?: unknown) => void;
  json: (body: unknown) => void;
}

export async function lidlReceiptProxy(
  req: ExpressLikeReq,
  res: ExpressLikeRes,
): Promise<void> {
  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const accessKey = (process.env.PROXY_ACCESS_KEY ?? '').trim();
  const vertexAi = {
    projectId: (process.env.GCP_PROJECT_ID ?? process.env.GOOGLE_CLOUD_PROJECT ?? '').trim() || undefined,
    location: (process.env.VERTEX_AI_LOCATION ?? '').trim() || undefined,
    model: (process.env.VERTEX_AI_MODEL ?? '').trim() || undefined,
  };

  const normalizedReq: ProxyHttpRequest = {
    method: req.method,
    path: req.path ?? req.url ?? '/',
    headers: req.headers,
    body: req.body,
  };

  try {
    const result = await handleProxyRequest(normalizedReq, { allowedOrigins, accessKey, vertexAi });
    for (const [key, value] of Object.entries(result.headers)) {
      res.set(key, value);
    }
    res.status(result.status);
    if (typeof result.body === 'string') {
      res.send(result.body);
    } else {
      res.json(result.body);
    }
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unexpected proxy error',
    });
  }
}
