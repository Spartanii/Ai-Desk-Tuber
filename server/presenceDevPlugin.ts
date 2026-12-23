import type { Plugin } from 'vite';
import { touchPresence } from './presenceCore.ts';
import { GITHUB_REF_CACHE_SEC } from './githubRefCore.ts';
import { handleGitHubRef, type StarHistoryCache } from './presence.ts';

const DEV_GITHUB_REF_CACHE_MAX = 256;
const MAX_BODY_BYTES = 1024;

function createDevTtlCache(): StarHistoryCache {
  const store = new Map<string, { expiresAt: number; status: number; headers: [string, string][]; body: ArrayBuffer }>();
  return {
    async match(request: Request) {
      const entry = store.get(request.url);
      if (!entry) return undefined;
      if (Date.now() > entry.expiresAt) {
        store.delete(request.url);
        return undefined;
      }
      return new Response(entry.body.slice(0), {
        status: entry.status,
        headers: new Headers(entry.headers),
      });
    },
    async put(request: Request, response: Response) {
      const body = await response.arrayBuffer();
      store.delete(request.url);
      if (store.size >= DEV_GITHUB_REF_CACHE_MAX) {
        const oldest = store.keys().next().value;
        if (oldest !== undefined) store.delete(oldest);
      }
      store.set(request.url, {
        expiresAt: Date.now() + GITHUB_REF_CACHE_SEC * 1000,
        status: response.status,
        headers: Array.from(response.headers.entries()),
        body,
      });
    },
  };
}

export function presenceDevPlugin(): Plugin {
  const sessions = new Map<string, number>();
  const githubRefCache = createDevTtlCache();
  const attachGitHubRefMiddleware = (middlewares: {
    use: (
      route: string,
      handler: (
        req: { url?: string; method?: string },
        res: {
          statusCode: number;
          headersSent: boolean;
          writableEnded?: boolean;
          destroyed?: boolean;
          setHeader: (name: string, value: string) => void;
          end: (body?: string | Buffer) => void;
        },
        next: () => void
      ) => void
    ) => void;
  }) => {
    middlewares.use('/api/github-ref', (req, res, next) => {
      let reqUrl: URL;
      try {
        reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      } catch {
        next();
        return;
      }
      if (reqUrl.origin !== 'http://127.0.0.1' || (reqUrl.pathname !== '/' && reqUrl.pathname !== '')) {
        next();
        return;
      }
      reqUrl.pathname = '/api/github-ref';
      const request = new Request(reqUrl, { method: req.method || 'GET' });
      void handleGitHubRef(request, reqUrl, { cacheStorage: githubRefCache }).then(
        async (workerRes) => {
          if (res.writableEnded || res.destroyed) return;
          res.statusCode = workerRes.status;
          workerRes.headers.forEach((value, key) => {
            res.setHeader(key, value);
          });
          const buf = Buffer.from(await workerRes.arrayBuffer());
          if (!res.writableEnded && !res.destroyed) {
            res.end(buf);
          }
        },
        () => {
          if (res.writableEnded || res.destroyed) return;
          if (!res.headersSent) {
            res.statusCode = 502;
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.setHeader('cache-control', 'no-store');
          }
          res.end(JSON.stringify({ error: 'GitHub ref resolution failed' }));
        }
      );
    });
  };
  function configure(server: import('vite').ViteDevServer | import('vite').PreviewServer) {
    server.middlewares.use('/api/presence', (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.statusCode = 405;
        res.end();
        return;
      }
      const sendJson = (statusCode: number, payload: unknown) => {
        if (res.writableEnded || res.destroyed) return;
        res.statusCode = statusCode;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        res.end(JSON.stringify(payload));
      };
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;
      let ended = false;
      req.on('error', () => {
        if (settled) return;
        settled = true;
        chunks.length = 0;
        sendJson(400, { error: 'Request stream error' });
      });
      req.on('aborted', () => {
        if (settled) return;
        settled = true;
        chunks.length = 0;
        sendJson(400, { error: 'Request aborted' });
      });
      req.on('close', () => {
        if (settled || ended || req.complete) return;
        settled = true;
        chunks.length = 0;
        sendJson(400, { error: 'Request closed prematurely' });
      });
      const rawContentLength = req.headers?.['content-length'];
      const contentLength = Number(Array.isArray(rawContentLength) ? rawContentLength[0] : rawContentLength || '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
        settled = true;
        if (req.httpVersionMajor !== 2) {
          res.setHeader('connection', 'close');
        }
        sendJson(413, { error: 'Payload too large' });
        req.resume?.();
        return;
      }
      req.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_BODY_BYTES) {
          settled = true;
          chunks.length = 0;
          if (req.httpVersionMajor !== 2) {
            res.setHeader('connection', 'close');
          }
          sendJson(413, { error: 'Payload too large' });
          req.resume?.();
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        ended = true;
        if (settled) return;
        settled = true;
        let id = '';
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: unknown } | null;
          if (body && typeof body === 'object' && typeof body.id === 'string') id = body.id;
        } catch {
          id = '';
        }
        const count = touchPresence(sessions, id, Date.now());
        sendJson(200, { count });
      });
    });

    attachGitHubRefMiddleware(server.middlewares);
  }
  return {
    name: 'studio-presence',
    configureServer: configure,
    configurePreviewServer: configure,
  };
}
