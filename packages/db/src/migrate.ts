import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { fileURLToPath } from 'node:url';
import { createDb } from './index.ts';
import { importRegions } from './regions.ts';

const { db, client } = createDb();
await client`CREATE EXTENSION IF NOT EXISTS pg_trgm`;
await migrate(db, { migrationsFolder: fileURLToPath(new URL('../migrations', import.meta.url)) });
console.log('Migrasi selesai');
const r = await importRegions(client, { force: process.argv.includes('--force-regions') });
console.log(r.imported ? `Referensi wilayah diimpor: ${r.rows} baris (versi ${r.version})` : `Referensi wilayah sudah terbaru (versi ${r.version})`);
await client.end();
