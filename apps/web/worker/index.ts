/**
 * Cloudflare Worker: proxies /api/* to the API on Render so the browser sees ONE origin.
 * Benefits: first-party refresh cookies (no third-party cookie blocking), no CORS, and the API
 * receives the real visitor IP (needed for office-network restrictions) via a trusted header.
 * Every other path is served from the static build (see wrangler.jsonc), never reaching this code.
 *
 * Variables: API_ORIGIN (wrangler.jsonc), PROXY_SECRET (Cloudflare dashboard secret).
 */
interface Env {
  API_ORIGIN: string;
  PROXY_SECRET: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** Waits before each retry of an upstream 429 that did not come from our API. */
const RETRY_DELAYS_MS = [400, 1200];

const jsonError = (status: number, code: string, message: string, retryAfter: string) =>
  new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json', 'retry-after': retryAfter },
  });

/**
 * Our API always answers in JSON. A 429 with any other body was produced in front of it
 * (Render's edge rate-limiting the shared Cloudflare egress IP), so it is safe to retry.
 */
const isEdgeRateLimit = (res: Response) =>
  res.status === 429 && !(res.headers.get('content-type') ?? '').includes('application/json');

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const target = new URL(url.pathname + url.search, env.API_ORIGIN).toString();

    const headers = new Headers(request.headers);
    headers.set('x-client-ip', request.headers.get('cf-connecting-ip') ?? '');
    headers.set('x-proxy-secret', env.PROXY_SECRET);
    headers.set('x-forwarded-host', url.host);
    headers.delete('host');

    // Buffer the body (API requests are small JSON) so the request can be replayed on retry.
    const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
    const send = () => fetch(target, { method: request.method, headers, body, redirect: 'manual' });

    try {
      let res = await send();
      for (const delay of RETRY_DELAYS_MS) {
        if (!isEdgeRateLimit(res)) return res;
        // Visible in Workers Logs (observability is enabled), so we can see exactly what Render sent.
        const snippet = (await res.text()).replace(/\s+/g, ' ').slice(0, 300);
        console.warn('upstream 429 from edge', {
          path: url.pathname,
          rndrId: res.headers.get('rndr-id'),
          cfRay: res.headers.get('cf-ray'),
          retryAfter: res.headers.get('retry-after'),
          snippet,
        });
        await new Promise((r) => setTimeout(r, delay));
        res = await send();
      }
      if (!isEdgeRateLimit(res)) return res;
      console.error('upstream 429 persisted after retries', { path: url.pathname, cfRay: res.headers.get('cf-ray') });
      // In practice this is the API asleep on Render's free tier; the keep-alive below prevents it.
      return jsonError(503, 'UPSTREAM_WAKING', 'The server is waking up. Please try again in about a minute.', '30');
    } catch {
      return jsonError(503, 'UPSTREAM_UNAVAILABLE', 'The server is starting up. Please try again in a moment.', '10');
    }
  },

  /** Cron trigger (wrangler.jsonc): keeps the free Render instance from going to sleep. */
  async scheduled(_controller: unknown, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      fetch(new URL('/healthz', env.API_ORIGIN).toString(), { signal: AbortSignal.timeout(90_000) })
        .then((res) => {
          if (!res.ok) console.warn('keep-alive ping not ok', { status: res.status, cfRay: res.headers.get('cf-ray') });
        })
        .catch((err: unknown) => console.warn('keep-alive ping failed', { error: String(err) })),
    );
  },
};
