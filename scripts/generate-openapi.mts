/**
 * Tulis docs/api/openapi.yaml, docs/api/postman_collection.json, dan tabel otomatis di docs/api/*.md dari kode (ADR-0049).
 * `npm run generate:openapi` menulis; `-- --check` hanya membandingkan (keluar 1 bila berbeda).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { API_FILES } from '../apps/api/src/api-v1/files.ts';

const check = process.argv.includes('--check');
let stale = 0;
for (const f of API_FILES()) {
  const url = new URL(`../${f.path}`, import.meta.url);
  let old = '';
  try { old = readFileSync(url, 'utf8'); } catch { /* belum ada */ }
  const next = f.render(old);
  if (old === next) continue;
  stale++;
  if (check) console.error(`Belum sinkron: ${f.path}`);
  else { writeFileSync(url, next); console.log(`Ditulis: ${f.path}`); }
}
if (check && stale) { console.error('Jalankan: npm run generate:openapi'); process.exit(1); }
if (!stale) console.log('Dokumentasi API sudah sinkron.');
process.exit(0);
