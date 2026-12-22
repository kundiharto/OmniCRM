/**
 * Guard "fitur baru wajib terdaftar" (ADR-0041). Memindai kode dan membandingkannya dengan registry fitur
 * (`packages/shared/src/features.ts`) — GAGAL bila ada rute/halaman/menu/izin/tabel baru yang belum terdaftar,
 * rute tanpa penjaga izin, atau klaim integrasi yang tak terbukti. Tanpa DB/jaringan. Tambah fitur baru → ikuti docs/feature-checklist.md.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from '@omni/db/schema';
import { ALL_PERMISSIONS, CAPABILITIES, FEATURES, NOTIFICATION_TYPES, PERMISSION_MODULES, REQUIRED_CAPS, featureOfTable, tableMatches, type Capability } from '@omni/shared';
import { exists, ls, read, scanRoutes } from './helpers/scan.ts';

/** DENY_TABLES dibaca dari sumber (mengimpor auto-meta.ts akan membuka koneksi DB/Redis). */
const DENY_TABLES = new Set([...read('apps/api/src/services/auto-meta.ts').match(/DENY_TABLES = new Set\(\[([\s\S]*?)\]\)/)![1]!.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]!));
const routeFile = (f: string) => (f.includes('/') ? `apps/api/src/${f}` : `apps/api/src/routes/${f}`);
const tableNames = Object.values(schema).filter((x) => is(x, PgTable)).map((t) => getTableConfig(t as PgTable).name).sort();
const owners = <T>(items: T[], pick: (f: (typeof FEATURES)[number]) => T[]) => items.map((it) => [it, FEATURES.filter((f) => pick(f).includes(it)).map((f) => f.id)] as const);

describe('registry fitur ↔ katalog izin', () => {
  test('id unik & tiap modul izin dimiliki tepat satu fitur', () => {
    assert.equal(new Set(FEATURES.map((f) => f.id)).size, FEATURES.length);
    const bad = owners(Object.keys(PERMISSION_MODULES), (f) => f.perms).filter(([, o]) => o.length !== 1);
    assert.deepEqual(bad.map(([m, o]) => `modul izin "${m}" dimiliki ${o.length} fitur (${o.join(',') || 'tak ada'}) — daftarkan di packages/shared/src/features.ts`), []);
    for (const f of FEATURES) for (const m of f.perms) assert.ok(m in PERMISSION_MODULES, `${f.id}: modul izin "${m}" tidak ada di katalog`);
  });

  test('izin tak terpakai (yatim) hanya boleh bila sengaja dicadangkan (plannedPerms)', () => {
    const code = [...ls('apps/api/src', /\.ts$/).map((f) => `apps/api/src/${f}`), ...ls('apps/web/src', /\.tsx?$/).map((f) => `apps/web/src/${f}`), ...ls('packages/shared/src', /\.ts$/).filter((f) => !/^(permissions|features)\.ts$/.test(f)).map((f) => `packages/shared/src/${f}`)]
      .map((f) => read(f)).join('\n');
    const planned = new Set(FEATURES.flatMap((f) => f.plannedPerms ?? []));
    const dynamic = (mod: string) => new RegExp(`['"\`]${mod}\\.\\$\\{`).test(code);
    const orphan = ALL_PERMISSIONS.filter((p) => !planned.has(p) && !dynamic(p.split('.')[0]!) && !new RegExp(`['"\`]${p.replace('.', '\\.')}['"\`]`).test(code));
    assert.deepEqual(orphan, [], 'izin ada di katalog tetapi tak dipakai di server/UI mana pun: pakai requirePerm/can, atau tambahkan ke plannedPerms fitur pemiliknya');
    const stale = [...planned].filter((p) => !ALL_PERMISSIONS.includes(p as never) || new RegExp(`['"\`]${p.replace('.', '\\.')}['"\`]`).test(code));
    assert.deepEqual(stale, [], 'plannedPerms yang sudah dipakai/tidak ada harus dihapus dari daftar');
  });

  test('jenis notifikasi merujuk izin yang ada dan modulnya terdaftar', () => {
    for (const [k, d] of Object.entries(NOTIFICATION_TYPES) as [string, { perm?: string }][]) if (d.perm) assert.ok(ALL_PERMISSIONS.includes(d.perm as never), `${k}: izin ${d.perm}`);
  });
});

describe('rute API ↔ registry & penjaga izin', () => {
  test('setiap berkas rute dimiliki tepat satu fitur; berkas terdaftar ada', () => {
    const files = ls('apps/api/src/routes', /\.ts$/);
    const claimed = FEATURES.flatMap((f) => f.routes.map((r) => [r, f.id] as const));
    for (const [r, id] of claimed) assert.ok(exists(routeFile(r)), `${id}: berkas rute ${r} tidak ada`);
    const bad = files.map((f) => [f, claimed.filter(([r]) => r === f).map(([, id]) => id)] as const).filter(([, o]) => o.length !== 1);
    assert.deepEqual(bad.map(([f, o]) => `routes/${f}: dimiliki ${o.length} fitur — daftarkan di features.ts (routes)`), []);
  });

  test('setiap rute: publik-by-design terdaftar, atau dijaga izin, atau cukup-login terdaftar', () => {
    const problems: string[] = [];
    for (const f of FEATURES) {
      const found = f.routes.flatMap((r) => scanRoutes(routeFile(r)));
      const keys = new Set(found.map((r) => r.key));
      for (const k of Object.keys(f.publicRoutes ?? {})) if (!keys.has(k)) problems.push(`${f.id}: publicRoutes "${k}" tidak ada lagi di kode — hapus`);
      for (const k of Object.keys(f.sessionRoutes ?? {})) if (!keys.has(k)) problems.push(`${f.id}: sessionRoutes "${k}" tidak ada lagi di kode — hapus`);
      for (const r of found) {
        if (f.publicRoutes?.[r.key]) continue;
        if (r.perm) continue;
        if (r.user && f.sessionRoutes?.[r.key]) continue;
        problems.push(
          r.user
            ? `${f.id}: ${r.key} (${r.file.split('/').pop()}) hanya cek login — beri requirePerm(...) atau daftarkan di sessionRoutes dengan alasan`
            : `${f.id}: ${r.key} (${r.file.split('/').pop()}) TANPA penjaga — beri requirePerm(...) atau, bila memang publik (token/API key/tanda tangan), daftarkan di publicRoutes dengan mekanisme pengamannya`,
        );
      }
    }
    assert.deepEqual(problems, []);
  });

  test('pemindai benar-benar menemukan rute (bukan kosong karena pola berubah)', () => {
    const total = FEATURES.flatMap((f) => f.routes).flatMap((r) => scanRoutes(routeFile(r))).length;
    assert.ok(total > 400, `hanya ${total} rute terbaca`);
  });
});

describe('halaman & menu web ↔ registry', () => {
  test('setiap halaman dimiliki tepat satu fitur', () => {
    const pages = ls('apps/web/src/pages', /\.tsx$/);
    const claimed = FEATURES.flatMap((f) => f.pages.map((p) => [p, f.id] as const));
    for (const [p, id] of claimed) assert.ok(exists(`apps/web/src/pages/${p}`), `${id}: halaman ${p} tidak ada`);
    const bad = pages.map((p) => [p, claimed.filter(([x]) => x === p).map(([, id]) => id)] as const).filter(([, o]) => o.length !== 1);
    assert.deepEqual(bad.map(([p, o]) => `pages/${p}: dimiliki ${o.length} fitur — daftarkan di features.ts (pages)`), []);
  });

  test('setiap menu di kode terdaftar dengan izin yang sama, dan sebaliknya', () => {
    const reg = new Map(FEATURES.flatMap((f) => (f.menu ?? []).map((m) => [m.to, { ...m, id: f.id }] as const)));
    const code = new Map<string, string[]>();
    const app = read('apps/web/src/App.tsx');
    for (const m of app.matchAll(/\{\s*to:\s*'(\/[a-z-]+)'[^}]*?(?:perm:\s*'([a-z_.]+)')?\s*\}/g)) code.set(m[1]!, m[2] ? [m[2]] : []);
    const settings = read('apps/web/src/pages/Settings.tsx');
    const nav = settings.slice(settings.indexOf('<aside'), settings.indexOf('</aside>'));
    let prevEnd = 0;
    for (const m of nav.matchAll(/<NavLink to="(\/settings\/[a-z-]+)"/g)) {
      const before = nav.slice(prevEnd, m.index);
      code.set(m[1]!, [...before.matchAll(/can\(me, '([a-z_.]+)'\)/g)].map((x) => x[1]!));
      prevEnd = m.index! + m[0].length;
    }
    assert.ok(code.size >= 25, `hanya ${code.size} menu terbaca`);
    const problems: string[] = [];
    for (const [to, perms] of code) {
      const r = reg.get(to);
      if (!r) problems.push(`menu ${to} belum terdaftar di features.ts (menu)`);
      else if (!perms.length && r.perm !== null) problems.push(`menu ${to}: kode tanpa pagar izin, registry menyebut ${r.perm}`);
      else if (perms.length && (r.perm === null || !perms.includes(r.perm))) problems.push(`menu ${to}: kode memakai [${perms}], registry ${r.perm}`);
      else if (!perms.length && !r.why) problems.push(`menu ${to}: terbuka untuk semua yang login — isi alasan (why) di registry`);
    }
    for (const to of reg.keys()) if (!code.has(to)) problems.push(`menu ${to} ada di registry tetapi tidak di kode`);
    assert.deepEqual(problems, []);
  });
});

describe('rute web dipagari izin', () => {
  test('setiap <Route> halaman di App.tsx & Settings.tsx dibungkus <Gate> (kecuali redirect)', () => {
    const bad: string[] = [];
    for (const f of ['apps/web/src/App.tsx', 'apps/web/src/pages/Settings.tsx']) {
      for (const m of read(f).matchAll(/<Route\s+(?:path="([^"]*)"|index)\s+element=\{([\s\S]*?)\}\s*\/>/g)) {
        if (/^<Navigate\b/.test(m[2]!.trim())) continue;
        // Pengecualian sengaja: kotak masuk notifikasi pribadi (sesi saja) & induk Pengaturan (tiap tab di dalamnya dipagari <Gate> sendiri)
        if (f.endsWith('App.tsx') && ['/notifications', '/settings/*'].includes(m[1] ?? '')) continue;
        if (!m[2]!.includes('<Gate')) bad.push(`${f.split('/').pop()}: route "${m[1] ?? 'index'}" tanpa <Gate>`);
      }
    }
    assert.deepEqual(bad, []);
  });
});

describe('tabel database ↔ registry', () => {
  test('setiap tabel dimiliki tepat satu fitur; pola tak usang', () => {
    assert.ok(tableNames.length > 100);
    const bad = tableNames.map((t) => [t, featureOfTable(t).map((f) => f.id)] as const).filter(([, o]) => o.length !== 1);
    assert.deepEqual(bad.map(([t, o]) => `tabel ${t}: dimiliki ${o.length} fitur (${o.join(',') || 'tak ada'}) — daftarkan di features.ts (tables)`), []);
    for (const f of FEATURES) for (const p of f.tables) assert.ok(tableNames.some((t) => tableMatches(p, t)), `${f.id}: pola tabel "${p}" tidak cocok tabel mana pun`);
  });

  test('DENY_TABLES Aksi Otomatis tidak memuat tabel yang sudah tak ada', () => {
    const stale = [...DENY_TABLES].filter((t) => !tableNames.includes(t) && !['wa_links_unused'].includes(t));
    assert.deepEqual(stale, []);
  });
});

describe('kemampuan integrasi per fitur', () => {
  test('fitur menyatakan setiap kemampuan wajib sesuai jenisnya, dengan alasan', () => {
    const problems: string[] = [];
    for (const f of FEATURES) {
      for (const cap of REQUIRED_CAPS[f.kind]) {
        const c = f.caps?.[cap];
        if (!c) problems.push(`${f.id}: kemampuan "${CAPABILITIES[cap].label}" belum dinyatakan (yes/na/gap + alasan)`);
        else if (c.note.trim().length < 8) problems.push(`${f.id}.${cap}: alasan terlalu pendek`);
      }
      for (const cap of Object.keys(f.caps ?? {})) if (!(cap in CAPABILITIES)) problems.push(`${f.id}: kemampuan tak dikenal ${cap}`);
    }
    assert.deepEqual(problems, []);
  });

  test('klaim "yes" terbukti di kode (bukti berkas#pola)', () => {
    const problems: string[] = [];
    for (const f of FEATURES) {
      for (const [cap, st] of Object.entries(f.caps ?? {}) as [Capability, NonNullable<(typeof FEATURES)[number]['caps']>[Capability]][]) {
        if (st?.s === 'yes' && !st.evidence) problems.push(`${f.id}.${cap}: klaim yes tanpa bukti`);
        if (st?.evidence) {
          const [file, pat] = st.evidence;
          if (!exists(file)) problems.push(`${f.id}.${cap}: bukti ${file} tidak ada`);
          else if (!new RegExp(pat).test(read(file))) problems.push(`${f.id}.${cap}: pola /${pat}/ tak ditemukan di ${file}`);
        }
      }
    }
    assert.deepEqual(problems, []);
  });

  test('Aksi Otomatis: tabel fitur data yang tidak di-deny otomatis jadi model; bila semua di-deny harus dinyatakan sengaja', () => {
    for (const f of FEATURES.filter((x) => x.kind === 'data')) {
      const tables = tableNames.filter((t) => f.tables.some((p) => tableMatches(p, t)));
      if (!tables.some((t) => !DENY_TABLES.has(t))) assert.ok(f.caps?.automation && f.caps.automation.s !== 'yes', `${f.id}: semua tabelnya di-deny dari Aksi Otomatis — nyatakan caps.automation (na/gap + alasan)`);
    }
  });

  test('autoAudit: setiap pola cocok minimal satu rute nyata', () => {
    const all = FEATURES.flatMap((f) => f.routes).flatMap((r) => scanRoutes(routeFile(r))).map((r) => `${r.method} ${r.path}`);
    for (const f of FEATURES) for (const p of f.autoAudit ?? []) assert.ok(all.some((k) => new RegExp(p).test(k)), `${f.id}: pola autoAudit /${p}/ tak cocok rute mana pun`);
  });

  test('ADR yang dirujuk fitur ada', () => {
    const adrs = ls('docs/adr', /\.md$/);
    for (const f of FEATURES) if (f.adr) assert.ok(adrs.some((a) => a.startsWith(`${f.adr}-`)), `${f.id}: ADR-${f.adr} tidak ada di docs/adr`);
  });
});
