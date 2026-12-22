/**
 * Petakan alamat teks lama ke kode wilayah (ADR-0029). Tidak menghapus apa pun:
 * teks asli disalin ke contacts.address_legacy, bagian yang tidak cocok dibiarkan & dilaporkan.
 *
 *   npm run addresses:map                    → simulasi (tidak mengubah data)
 *   npm run addresses:map -- --apply         → terapkan
 *   opsi: --workspace=<uuid>  --out=<berkas.csv>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { contacts } from '@omni/db';
import { REGION_ATTR_KEYS } from '@omni/shared';
import { db } from '../../apps/api/src/context.ts';
import { addressOf, mapAddressText } from '../../apps/api/src/services/address.ts';

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const apply = process.argv.includes('--apply');
const out = resolve(arg('out') ?? '.data/address-mapping-report.csv');
const ws = arg('workspace');

const rows = await db
  .select()
  .from(contacts)
  .where(and(isNull(contacts.regionCode), isNull(contacts.anonymizedAt), isNull(contacts.addressLegacy), sql`${contacts.customAttrs} ?| array['negara','provinsi','kota','kecamatan','kelurahan','kode_pos']`, ws ? eq(contacts.workspaceId, ws) : undefined));

const count = { diperiksa: rows.length, cocok: 0, sebagian: 0, 'tidak cocok': 0, 'luar negeri': 0 };
const cell = (v: unknown) => `"${String(v ?? '').replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
const report = ['workspace_id,contact_id,status,teks_asli,kode_wilayah,wilayah,belum_cocok,keterangan'];

for (const c of rows) {
  const text = addressOf(c.customAttrs);
  const original = Object.fromEntries(REGION_ATTR_KEYS.filter((k) => text[k]).map((k) => [k, text[k]!]));
  const m = await mapAddressText(text);
  const foreign = !!m.countryCode && m.countryCode !== 'ID';
  const status = foreign ? 'luar negeri' : !m.unmatched.length && m.region ? 'cocok' : m.region ? 'sebagian' : 'tidak cocok';
  count[status]++;
  report.push([c.workspaceId, c.id, status, JSON.stringify(original), m.region?.code, m.region?.label, m.unmatched.join(' '), m.messages.join('; ')].map(cell).join(','));
  if (!apply) continue;
  await db
    .update(contacts)
    .set(
      foreign
        ? { countryCode: m.countryCode }
        : {
            countryCode: m.countryCode,
            regionCode: m.region?.code ?? null,
            postalCode: m.postalCode,
            // Nama kanonik menimpa yang cocok; teks yang tidak cocok tetap di tempatnya
            customAttrs: { ...c.customAttrs, ...Object.fromEntries(Object.entries(m.canonical).filter(([k]) => !m.unmatched.includes(k))) },
            addressLegacy: { values: original, unmatched: m.unmatched, at: new Date().toISOString() },
          },
    )
    .where(eq(contacts.id, c.id));
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `﻿${report.join('\r\n')}\r\n`, { mode: 0o600 });
console.log(apply ? 'DITERAPKAN' : 'SIMULASI (tambahkan --apply untuk menerapkan)');
console.table(count);
console.log(`Laporan: ${out}`);
process.exit(0);
