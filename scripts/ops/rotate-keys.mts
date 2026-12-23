/**
 * Rotasi APP_ENCRYPTION_KEY (Fase 10).
 * 1. Buat kunci baru:   openssl rand -base64 32
 * 2. Set APP_ENCRYPTION_KEY=<baru> dan APP_ENCRYPTION_KEYS_OLD=<lama>, restart semua proses
 *    (data lama tetap terbaca; data baru memakai kunci baru).
 * 3. Jalankan: npm run keys:rotate — enkripsi ulang semua kolom terenkripsi (idempoten, aman diulang).
 * 4. Setelah selesai tanpa error, hapus APP_ENCRYPTION_KEYS_OLD dan restart.
 */
import postgres from 'postgres';
import { reencrypt } from '../../packages/server/src/crypto.ts';

const sql = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => undefined });
const targets: { table: string; key: string[]; cols: string[] }[] = [
  { table: 'channels', key: ['id'], cols: ['config_encrypted'] },
  { table: 'wa_auth_keys', key: ['channel_id', 'key'], cols: ['value'] },
  { table: 'ai_sources', key: ['id'], cols: ['api_key_enc', 'custom_headers_enc'] },
  { table: 'ai_oauth_tokens', key: ['source_id'], cols: ['access_token_enc', 'refresh_token_enc'] },
  { table: 'webhooks', key: ['id'], cols: ['secret_enc'] },
  { table: 'calendar_connections', key: ['id'], cols: ['credentials_enc'] },
  { table: 'spam_feeds', key: ['id'], cols: ['secret_enc'] },
  { table: 'api_keys', key: ['id'], cols: ['assertion_secret_enc'] },
  { table: 'workspace_integrations', key: ['id'], cols: ['config_encrypted'] },
  { table: 'notification_settings', key: ['workspace_id'], cols: ['vapid_private_key_enc'] },
];

let changed = 0;
let current = 0;
let failed = 0;
for (const t of targets) {
  const exists = await sql`select 1 from information_schema.tables where table_name = ${t.table}`;
  if (!exists.length) continue;
  const rows = await sql.unsafe(`select ${[...t.key, ...t.cols].join(', ')} from ${t.table}`);
  for (const r of rows) {
    const set: Record<string, string> = {};
    for (const c of t.cols) {
      if (r[c] == null) continue;
      try {
        const next = reencrypt(r[c]);
        if (next) set[c] = next;
        else current++;
      } catch (err) {
        failed++;
        console.error(`✗ ${t.table} ${t.key.map((k) => r[k]).join('/')}.${c}: ${(err as Error).message}`);
      }
    }
    const cols = Object.keys(set);
    if (cols.length) {
      const where = t.key.map((k, i) => `${k} = $${i + 1}`).join(' and ');
      await sql.unsafe(`update ${t.table} set ${cols.map((c, i) => `${c} = $${t.key.length + i + 1}`).join(', ')} where ${where}`, [...t.key.map((k) => r[k]), ...cols.map((c) => set[c]!)]);
      changed += cols.length;
    }
  }
  console.log(`✓ ${t.table}`);
}
console.log(`Selesai: ${changed} nilai dienkripsi ulang, ${current} sudah memakai kunci aktif, ${failed} gagal.`);
await sql.end();
process.exit(failed ? 1 : 0);
