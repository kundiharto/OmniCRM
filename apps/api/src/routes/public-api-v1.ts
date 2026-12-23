/** Titik masuk API publik /api/v1 + dokumentasinya (ADR-0049). Endpoint dideklarasikan di `src/api-v1/`. */
import type { FastifyInstance } from 'fastify';
import { DOCS_CSP, DOCS_CSS, DOCS_HTML, DOCS_JS } from '../api-v1/docs-page.ts';
import { registerV1 } from '../api-v1/index.ts';
import { buildOpenApi, buildPostman } from '../api-v1/openapi.ts';

/** Alamat publik API untuk dokumentasi: PUBLIC_BASE_URL, atau port lokal. */
export const apiBaseUrl = () => (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.API_PORT ?? 3001}`).replace(/\/$/, '');
let spec: ReturnType<typeof buildOpenApi> | null = null;
export const openApiSpec = () => (spec ??= buildOpenApi(apiBaseUrl()));

/** Bawaan: tampil di pengembangan, mati di produksi kecuali diizinkan. openapi.json selalu tersedia. */
export const docsEnabled = () => (process.env.ENABLE_PUBLIC_API_DOCS ? /^(1|true)$/i.test(process.env.ENABLE_PUBLIC_API_DOCS) : process.env.NODE_ENV !== 'production');

export async function publicApiV1Routes(app: FastifyInstance, opts: { root: FastifyInstance }) {
  registerV1(app, opts.root);
  app.get('/openapi.json', async (req) => {
    req.guarded = true;
    return openApiSpec();
  });
}

export async function apiDocsRoutes(app: FastifyInstance) {
  if (!docsEnabled()) return;
  const files: [string, string, () => string][] = [
    ['/docs/api', 'text/html; charset=utf-8', () => DOCS_HTML],
    ['/docs/api/app.css', 'text/css; charset=utf-8', () => DOCS_CSS],
    ['/docs/api/app.js', 'application/javascript; charset=utf-8', () => DOCS_JS],
    ['/docs/api/postman.json', 'application/json; charset=utf-8', () => JSON.stringify(buildPostman(openApiSpec()))],
  ];
  for (const [url, type, body] of files)
    app.get(url, async (req, reply) => {
      req.guarded = true;
      return reply.header('content-type', type).header('content-security-policy', DOCS_CSP).header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer').header('cache-control', 'no-cache').send(body());
    });
}
