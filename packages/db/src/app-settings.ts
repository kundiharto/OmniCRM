/**
 * Layanan konfigurasi terpusat (ADR-0036): baca ber-cache, tulis tervalidasi + riwayat.
 * Dipakai bersama oleh apps/api dan apps/worker — `createSettingsService(db)`.
 *
 * Urutan nilai efektif: baris `app_settings` (valid, dijepit) → env lama (bila didaftarkan) → bawaan registry.
 * Gagal membaca DB TIDAK pernah menjatuhkan pemanggil: kembali ke bawaan.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { SETTINGS_REGISTRY, SETTING_BY_KEY, coerceSetting, resolveSetting, type SettingDef, type SettingValue } from '@omni/shared';
import type { Db } from './index.ts';
import { appSettings, appSettingsHistory } from './schema.ts';

const TTL_MS = 15_000;

export interface SettingActor { id: string | null; name?: string | null }
export interface SettingChange { key: string; old: SettingValue; new: SettingValue; clamped: boolean; action: 'set' | 'reset' }

/** Bawaan efektif: env lama (jika ada & valid) menggantikan bawaan registry, supaya deployment lama tidak berubah perilaku. */
export function effectiveDefault(def: SettingDef): SettingValue {
  if (def.env && typeof process !== 'undefined') {
    const raw = process.env[def.env];
    if (raw !== undefined && raw !== '' && def.type === 'number') {
      const r = coerceSetting(def, Number(raw));
      if (r.ok) return r.value;
    }
  }
  return def.default;
}

export function createSettingsService(db: Db) {
  const cache = new Map<string, { at: number; rows: Map<string, { value: unknown; updatedAt: Date; updatedBy: string | null }> }>();

  async function rows(workspaceId: string) {
    const hit = cache.get(workspaceId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
    try {
      const list = await db.select().from(appSettings).where(eq(appSettings.workspaceId, workspaceId));
      const m = new Map(list.map((r) => [r.key, { value: r.value, updatedAt: r.updatedAt, updatedBy: r.updatedBy }]));
      cache.set(workspaceId, { at: Date.now(), rows: m });
      return m;
    } catch {
      return hit?.rows ?? new Map();
    }
  }

  const def = (key: string) => {
    const d = SETTING_BY_KEY.get(key);
    if (!d) throw new Error(`Parameter tidak terdaftar: ${key}`);
    return d;
  };

  return {
    /** Nilai efektif satu parameter. Kunci tak terdaftar = kesalahan programmer (dilempar). */
    async get<T extends SettingValue = number>(workspaceId: string, key: string): Promise<NoInfer<T>> {
      const d = def(key);
      return resolveSetting(d, (await rows(workspaceId)).get(key)?.value, effectiveDefault(d)) as T;
    },

    /** Semua nilai efektif + info penyimpangan dari bawaan (untuk UI). */
    async all(workspaceId: string) {
      const r = await rows(workspaceId);
      const values: Record<string, SettingValue> = {};
      const changed: Record<string, { updatedAt: string; updatedBy: string | null }> = {};
      for (const d of SETTINGS_REGISTRY) {
        const row = r.get(d.key);
        values[d.key] = resolveSetting(d, row?.value, effectiveDefault(d));
        if (row && JSON.stringify(values[d.key]) !== JSON.stringify(effectiveDefault(d))) changed[d.key] = { updatedAt: row.updatedAt.toISOString(), updatedBy: row.updatedBy };
      }
      return { values, changed, defaults: Object.fromEntries(SETTINGS_REGISTRY.map((d) => [d.key, effectiveDefault(d)])) as Record<string, SettingValue> };
    },

    /** Ubah banyak parameter sekaligus (atomik). Nilai di luar rentang dijepit; tipe salah / kunci asing ditolak. */
    async set(workspaceId: string, patch: Record<string, unknown>, actor: SettingActor, allow?: (d: SettingDef) => boolean) {
      const errors: string[] = [];
      const plan: { d: SettingDef; value: SettingValue; clamped: boolean }[] = [];
      for (const [key, raw] of Object.entries(patch)) {
        const d = SETTING_BY_KEY.get(key);
        if (!d) { errors.push(`Parameter tidak dikenal: ${key}`); continue; }
        if (allow && !allow(d)) { errors.push(`${d.label}: Anda tidak berhak mengubah parameter ini`); continue; }
        const r = coerceSetting(d, raw);
        if (!r.ok) { errors.push(r.error); continue; }
        plan.push({ d, value: r.value, clamped: r.clamped });
      }
      if (errors.length) return { ok: false as const, errors };
      const changes: SettingChange[] = [];
      await db.transaction(async (tx) => {
        const cur = new Map((await tx.select().from(appSettings).where(eq(appSettings.workspaceId, workspaceId))).map((x) => [x.key, x.value]));
        for (const { d, value, clamped } of plan) {
          const before = resolveSetting(d, cur.get(d.key), effectiveDefault(d));
          if (JSON.stringify(before) === JSON.stringify(value)) continue;
          if (JSON.stringify(value) === JSON.stringify(effectiveDefault(d))) {
            await tx.delete(appSettings).where(and(eq(appSettings.workspaceId, workspaceId), eq(appSettings.key, d.key)));
          } else {
            await tx.insert(appSettings).values({ workspaceId, key: d.key, value, updatedBy: actor.id }).onConflictDoUpdate({ target: [appSettings.workspaceId, appSettings.key], set: { value, updatedBy: actor.id, updatedAt: new Date() } });
          }
          await tx.insert(appSettingsHistory).values({ workspaceId, key: d.key, oldValue: before, newValue: value, action: 'set', changedBy: actor.id, changedByName: actor.name ?? null });
          changes.push({ key: d.key, old: before, new: value, clamped, action: 'set' });
        }
      });
      cache.delete(workspaceId);
      return { ok: true as const, changes };
    },

    /** Kembalikan ke bawaan (kunci tertentu, atau semua parameter satu grup). */
    async reset(workspaceId: string, keys: string[], actor: SettingActor, allow?: (d: SettingDef) => boolean) {
      const defs = keys.map((k) => SETTING_BY_KEY.get(k)).filter((d): d is SettingDef => !!d && (!allow || allow(d)));
      const changes: SettingChange[] = [];
      if (!defs.length) return { ok: true as const, changes };
      await db.transaction(async (tx) => {
        const cur = new Map((await tx.select().from(appSettings).where(and(eq(appSettings.workspaceId, workspaceId), inArray(appSettings.key, defs.map((d) => d.key))))).map((x) => [x.key, x.value]));
        for (const d of defs) {
          if (!cur.has(d.key)) continue;
          const before = resolveSetting(d, cur.get(d.key), effectiveDefault(d));
          await tx.delete(appSettings).where(and(eq(appSettings.workspaceId, workspaceId), eq(appSettings.key, d.key)));
          await tx.insert(appSettingsHistory).values({ workspaceId, key: d.key, oldValue: before, newValue: effectiveDefault(d), action: 'reset', changedBy: actor.id, changedByName: actor.name ?? null });
          changes.push({ key: d.key, old: before, new: effectiveDefault(d), clamped: false, action: 'reset' });
        }
      });
      cache.delete(workspaceId);
      return { ok: true as const, changes };
    },

    async history(workspaceId: string, opts: { key?: string; limit?: number } = {}) {
      return db
        .select()
        .from(appSettingsHistory)
        .where(and(eq(appSettingsHistory.workspaceId, workspaceId), opts.key ? eq(appSettingsHistory.key, opts.key) : undefined))
        .orderBy(desc(appSettingsHistory.createdAt))
        .limit(Math.min(200, Math.max(1, opts.limit ?? 50)));
    },

    invalidate: (workspaceId?: string) => (workspaceId ? void cache.delete(workspaceId) : cache.clear()),
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;
