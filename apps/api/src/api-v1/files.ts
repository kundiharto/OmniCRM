/** Isi berkas dokumentasi API yang diturunkan dari kode; dipakai `npm run generate:openapi` dan tes drift. */
import { API_V1_SCOPES, WEBHOOK_V1_EVENTS } from '@omni/shared';
import { ROUTES } from './index.ts';
import { buildOpenApi, buildPostman, openPath } from './openapi.ts';

const DOCS_BASE = 'https://crm.domainanda.com';
const PLAIN = /^[A-Za-z_][\w./-]*$/;
const RESERVED = /^(true|false|null|yes|no|on|off|y|n|~)$/i;
const str = (s: string) => (PLAIN.test(s) && !RESERVED.test(s) ? s : JSON.stringify(s));

/** Penulis YAML kecil: cukup untuk JSON murni; teks yang ambigu selalu diberi tanda kutip. */
export function toYaml(v: unknown, pad = ''): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return str(v);
  if (typeof v !== 'object') return String(v);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  const nested = (x: unknown) => x !== null && typeof x === 'object' && Object.keys(x).length > 0;
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    return v.map((x) => (nested(x) ? `${pad}- ${toYaml(x, `${pad}  `).trimStart()}` : `${pad}- ${toYaml(x)}`)).join('\n');
  }
  const entries = Object.entries(v).filter(([, x]) => x !== undefined);
  if (!entries.length) return '{}';
  return entries.map(([k, x]) => `${pad}${str(k)}:${nested(x) ? `\n${toYaml(x, `${pad}  `)}` : ` ${toYaml(x)}`}`).join('\n');
}

const cell = (s: string) => s.replace(/\|/g, '\\|');
const scopeTable = () => ['| Scope | Memberi akses ke |', '|---|---|', ...Object.entries(API_V1_SCOPES).map(([k, d]) => `| \`${k}\` | ${cell(d)} |`)].join('\n');
const endpointTable = () => ['| Endpoint | Kegunaan | Scope |', '|---|---|---|', ...ROUTES.map((r) => `| \`${r.method} ${openPath(r.path)}\` | ${cell(r.summary)} | ${r.scope === 'public' ? 'tanpa kunci' : r.scope ? `\`${r.scope}\`` : 'kunci apa pun'} |`)].join('\n');
const eventTable = () => ['| Event | Dikirim saat |', '|---|---|', ...Object.entries(WEBHOOK_V1_EVENTS).map(([k, d]) => `| \`${k}\` | ${cell(d)} |`)].join('\n');

/** Ganti isi di antara `<!-- otomatis:nama -->` dan `<!-- /otomatis:nama -->`. */
function fill(doc: string, name: string, body: string) {
  const re = new RegExp(`(<!-- otomatis:${name} -->)[\\s\\S]*?(<!-- /otomatis:${name} -->)`);
  if (!re.test(doc)) throw new Error(`Penanda otomatis:${name} tidak ditemukan`);
  return doc.replace(re, (_, a: string, b: string) => `${a}\n${body}\n${b}`);
}

export const API_FILES = (): { path: string; render: (old: string) => string }[] => {
  const spec = JSON.parse(JSON.stringify(buildOpenApi(DOCS_BASE))) as ReturnType<typeof buildOpenApi>;
  const handover = (spec.webhooks as Record<string, any>)['conversation.handover_to_human'].post.requestBody.content['application/json'].example;
  return [
    { path: 'docs/api/openapi.yaml', render: () => `# Dihasilkan otomatis oleh \`npm run generate:openapi\`. Jangan diubah dengan tangan.\n${toYaml(spec)}\n` },
    { path: 'docs/api/postman_collection.json', render: () => `${JSON.stringify(buildPostman(spec), null, 2)}\n` },
    { path: 'docs/api/README.md', render: (old) => fill(fill(old, 'scope', scopeTable()), 'endpoint', endpointTable()) },
    { path: 'docs/api/webhooks.md', render: (old) => fill(fill(old, 'event', eventTable()), 'handover', `\`\`\`json\n${JSON.stringify(handover, null, 2)}\n\`\`\``) },
  ];
};
