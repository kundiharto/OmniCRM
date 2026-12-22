/**
 * Mandatory test-database identity guard (decision D27).
 *
 * Every migration, reset, seed or integration test against the test database MUST pass through this guard
 * (via scripts/testdb/run-on-test-db.sh, or `node --import tsx --import scripts/testdb/preload.mts`).
 *
 * Fail-closed rules:
 *  - Reads ONLY TEST_DATABASE_URL. It never reads a default and never falls back to DATABASE_URL.
 *  - If DATABASE_URL is set it must be identical to TEST_DATABASE_URL (prevents code paths that read
 *    DATABASE_URL from silently reaching the development database).
 *  - Host, port, database and user in the URL must match the expected identity.
 *  - The port must be 5434 and never 5433; the database name must be omni_crm_test and end with _test.
 *  - After connecting, the SERVER must confirm database, user, port, the instance marker, and that the role is
 *    not a superuser and has no elevated attributes; and that no database named like the dev DB exists.
 * Any failed or unverifiable check throws; nothing runs.
 */
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';

const EXPECT = {
  hosts: new Set(['127.0.0.1', 'localhost']),
  port: '5434',
  forbiddenPorts: new Set(['5433']),
  db: 'omni_crm_test',
  role: 'omni_test',
  marker: 'omni-crm-test-5434',
  forbiddenDatabases: ['omni_crm'], // the development database name must not exist on the test instance
};

export interface Identity {
  host: string;
  port: string;
  database: string;
  user: string;
  serverPort: number;
  superuser: boolean;
  marker: string | null;
}

function fail(reasons: string[]): never {
  throw new Error(`TEST DATABASE GUARD FAILED:\n - ${reasons.join('\n - ')}\nNothing was executed.`);
}

export async function assertTestDatabaseIdentity(env: NodeJS.ProcessEnv = process.env): Promise<Identity> {
  const reasons: string[] = [];
  const url = env.TEST_DATABASE_URL;
  if (!url) fail(['TEST_DATABASE_URL is not set (there is intentionally no default and no fallback to DATABASE_URL)']);

  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return fail(['TEST_DATABASE_URL is not a valid URL']);
  }
  const dbName = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const expectedPort = env.TEST_DB_EXPECTED_PORT ?? EXPECT.port;
  const expectedName = env.TEST_DB_EXPECTED_NAME ?? EXPECT.db;
  const expectedRole = env.TEST_DB_EXPECTED_ROLE ?? EXPECT.role;
  const expectedMarker = env.TEST_DB_INSTANCE_MARKER ?? EXPECT.marker;

  if (!EXPECT.hosts.has(u.hostname)) reasons.push(`host "${u.hostname}" is not loopback`);
  if (u.port !== EXPECT.port || expectedPort !== EXPECT.port) reasons.push(`port must be ${EXPECT.port} (url=${u.port || '(default)'}, expected=${expectedPort})`);
  if (EXPECT.forbiddenPorts.has(u.port)) reasons.push(`port ${u.port} is the DEVELOPMENT instance`);
  if (dbName !== EXPECT.db || expectedName !== EXPECT.db) reasons.push(`database must be ${EXPECT.db} (url="${dbName}", expected="${expectedName}")`);
  if (!dbName.endsWith('_test')) reasons.push('database name must end with _test');
  if (decodeURIComponent(u.username) !== EXPECT.role || expectedRole !== EXPECT.role) reasons.push(`user must be ${EXPECT.role}`);
  if (!u.password) reasons.push('URL has no password (the test instance requires scram authentication)');
  if (expectedMarker !== EXPECT.marker) reasons.push('instance marker override is not allowed');

  const dev = env.DATABASE_URL;
  if (dev && dev !== url) reasons.push('DATABASE_URL is set and differs from TEST_DATABASE_URL (could reach the development database); unset it or use run-on-test-db.sh');
  if (reasons.length) fail(reasons);

  // Server-side confirmation (a URL can lie; the server cannot).
  const sql = postgres(url, { max: 1, connect_timeout: 5, onnotice: () => undefined });
  try {
    const [r] = await sql<
      {
        db: string;
        usr: string;
        sess: string;
        port: number;
        su: boolean;
        elevated: boolean;
        bypass: boolean;
        marker: string | null;
        devdb: number;
      }[]
    >`select current_database() as db, current_user as usr, session_user as sess, inet_server_port() as port,
        (select rolsuper from pg_roles where rolname = current_user) as su,
        (select rolcreatedb or rolcreaterole or rolreplication from pg_roles where rolname = current_user) as elevated,
        (select rolbypassrls from pg_roles where rolname = current_user) as bypass,
        nullif(current_setting('omni.test_instance', true), '') as marker,
        (select count(*)::int from pg_database where datname = any(${EXPECT.forbiddenDatabases})) as devdb`;
    if (!r) return fail(['server returned no identity row']);
    const bad: string[] = [];
    if (r.db !== EXPECT.db) bad.push(`server says database=${r.db}`);
    if (r.usr !== EXPECT.role || r.sess !== EXPECT.role) bad.push(`server says user=${r.usr}/session=${r.sess}`);
    if (String(r.port) !== EXPECT.port) bad.push(`server says port=${r.port}`);
    if (r.su) bad.push('role is a SUPERUSER');
    if (r.elevated) bad.push('role has CREATEDB/CREATEROLE/REPLICATION');
    if (r.bypass) bad.push('role has BYPASSRLS');
    if (r.marker !== EXPECT.marker) bad.push(`instance marker missing/incorrect (got ${r.marker})`);
    if (r.devdb > 0) bad.push('a database named like the development database exists on this instance');
    if (bad.length) fail(bad);
    return { host: u.hostname, port: u.port, database: r.db, user: r.usr, serverPort: r.port, superuser: r.su, marker: r.marker };
  } finally {
    await sql.end({ timeout: 2 });
  }
}

// CLI: `tsx scripts/testdb/guard.mts` prints the verified identity (never the password) and exits 0, or exits 1.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertTestDatabaseIdentity()
    .then((id) => console.log(`test database identity verified: ${JSON.stringify(id)}`))
    .catch((e: Error) => {
      console.error(e.message);
      process.exit(1);
    });
}
