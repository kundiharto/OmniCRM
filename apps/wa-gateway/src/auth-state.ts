import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from 'baileys';
import { waAuthKeys, type Db } from '@omni/db';
import { decrypt, encrypt } from '@omni/server';

/**
 * Penyimpanan kredensial sesi Baileys di Postgres (terenkripsi AES-GCM).
 * Keuntungan dibanding file: tahan redeploy/container baru, bisa di-backup bersama DB,
 * dan tidak ada file kredensial tergeletak di disk.
 */
export async function useDbAuthState(db: Db, channelId: string) {
  const serialize = (v: unknown) => encrypt(JSON.stringify(v, BufferJSON.replacer));
  const deserialize = (v: string) => JSON.parse(decrypt(v), BufferJSON.reviver);

  const [credsRow] = await db
    .select()
    .from(waAuthKeys)
    .where(and(eq(waAuthKeys.channelId, channelId), eq(waAuthKeys.key, 'creds')));
  const creds: AuthenticationCreds = credsRow ? deserialize(credsRow.value) : initAuthCreds();

  const state: AuthenticationState = {
    creds,
    keys: {
      async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
        const out: { [id: string]: SignalDataTypeMap[T] } = {};
        if (!ids.length) return out;
        const rows = await db
          .select()
          .from(waAuthKeys)
          .where(and(eq(waAuthKeys.channelId, channelId), inArray(waAuthKeys.key, ids.map((id) => `${type}:${id}`))));
        for (const row of rows) {
          const id = row.key.slice(type.length + 1);
          let value = deserialize(row.value);
          if (type === 'app-state-sync-key' && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value);
          }
          out[id] = value;
        }
        return out;
      },
      /** Baileys 7.2: dipakai untuk membersihkan 'message-secret' milik chat yang dihapus. */
      async *listIds(type: keyof SignalDataTypeMap) {
        const rows = await db
          .select({ key: waAuthKeys.key })
          .from(waAuthKeys)
          .where(and(eq(waAuthKeys.channelId, channelId), sql`${waAuthKeys.key} like ${type + ':%'}`));
        for (const row of rows) yield row.key.slice(type.length + 1);
      },
      async set(data) {
        const upserts: { channelId: string; key: string; value: string; updatedAt: Date }[] = [];
        const deletes: string[] = [];
        for (const type of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
          for (const [id, value] of Object.entries(data[type] ?? {})) {
            const key = `${type}:${id}`;
            if (value) upserts.push({ channelId, key, value: serialize(value), updatedAt: new Date() });
            else deletes.push(key);
          }
        }
        await db.transaction(async (tx) => {
          if (upserts.length) {
            await tx
              .insert(waAuthKeys)
              .values(upserts)
              .onConflictDoUpdate({
                target: [waAuthKeys.channelId, waAuthKeys.key],
                set: { value: sqlExcluded('value'), updatedAt: new Date() },
              });
          }
          if (deletes.length) {
            await tx.delete(waAuthKeys).where(and(eq(waAuthKeys.channelId, channelId), inArray(waAuthKeys.key, deletes)));
          }
        });
      },
    },
  };

  return {
    state,
    async saveCreds() {
      await db
        .insert(waAuthKeys)
        .values({ channelId, key: 'creds', value: serialize(state.creds) })
        .onConflictDoUpdate({
          target: [waAuthKeys.channelId, waAuthKeys.key],
          set: { value: serialize(state.creds), updatedAt: new Date() },
        });
    },
    hasCreds: !!credsRow,
  };
}

export async function clearAuthState(db: Db, channelId: string) {
  await db.delete(waAuthKeys).where(eq(waAuthKeys.channelId, channelId));
}

function sqlExcluded(column: string) {
  return sql.raw(`excluded.${column}`);
}
