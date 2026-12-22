import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import type postgres from 'postgres';
import { regionKey } from '@omni/shared';

/** Impor referensi wilayah dari packages/db/data (ADR-0029). Idempoten: dilewati bila versi sudah sama. */
const dataFile = (n: string) => fileURLToPath(new URL(`../data/${n}`, import.meta.url));

export async function importRegions(client: postgres.Sql, opts: { force?: boolean } = {}) {
  const meta = JSON.parse(readFileSync(dataFile('wilayah-id.meta.json'), 'utf8')) as { version: string; rows: number };
  const [current] = await client<{ version: string; n: number }[]>`select m.version, (select count(*)::int from regions where active) as n from region_meta m where m.id = 'id'`;
  if (!opts.force && current?.version === meta.version && current.n === meta.rows) return { imported: false, version: meta.version, rows: current.n };

  const rows = gunzipSync(readFileSync(dataFile('wilayah-id.tsv.gz')))
    .toString('utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [code, name, postal] = line.split('\t') as [string, string, string];
      const parts = code.split('.');
      const level = parts.length;
      const kind =
        level === 1 ? 'provinsi' : level === 2 ? (name.startsWith('Kota') ? 'kota' : 'kabupaten') : level === 3 ? 'kecamatan' : parts[3]!.startsWith('1') ? 'kelurahan' : 'desa';
      return { code, parent_code: level === 1 ? null : parts.slice(0, -1).join('.'), level, name, kind, search: regionKey(name, level), postal_code: postal || null, active: true };
    });
  if (rows.length !== meta.rows) throw new Error(`Berkas wilayah rusak: ${rows.length} baris, seharusnya ${meta.rows}`);

  await client.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(7260029)`;
    await tx`update regions set active = false`;
    for (let i = 0; i < rows.length; i += 4000) {
      await tx`insert into regions ${tx(rows.slice(i, i + 4000))} on conflict (code) do update set
        parent_code = excluded.parent_code, level = excluded.level, name = excluded.name, kind = excluded.kind,
        search = excluded.search, postal_code = excluded.postal_code, active = true`;
    }
    await tx`insert into region_meta (id, version, meta) values ('id', ${meta.version}, ${JSON.stringify(meta)}::jsonb)
      on conflict (id) do update set version = excluded.version, meta = excluded.meta, imported_at = now()`;
  });
  return { imported: true, version: meta.version, rows: rows.length };
}
