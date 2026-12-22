/**
 * Preload guard: `node --import tsx --import ./scripts/testdb/preload.mts <entry>` refuses to start the process unless the
 * test database identity is verified. Intended for migration, seed, reset and integration-test entry points (D27).
 */
import { assertTestDatabaseIdentity } from './guard.mts';

await assertTestDatabaseIdentity();
