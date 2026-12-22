import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.ts';

export * from './schema.ts';
export * from './app-settings.ts';
export { schema };

export function createDb(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('DATABASE_URL belum diset');
  const client = postgres(url, { max: Number(process.env.DB_POOL_MAX ?? 10) });
  return { db: drizzle(client, { schema }), client };
}

export type Db = ReturnType<typeof createDb>['db'];
