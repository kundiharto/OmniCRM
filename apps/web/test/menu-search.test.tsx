/** Pencarian menu global (ADR-0044): indeks lengkap & tidak basi, pencarian toleran, izin, rendering palette. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  FEATURES, MENU_ACTIONS, MENU_PAGES, SETTINGS_REGISTRY, buildSearchIndex, editDistance, highlight, searchIndex, snippet, stem,
  type SearchEntry,
} from '@omni/shared';
import { canSeeEntry } from '../src/components/CommandPalette';
import type { Me } from '../src/lib/api';

const root = new URL('../../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');

const ALL = () => true;
const top = (q: string, canSee: (e: SearchEntry) => boolean = ALL, n = 3) => searchIndex(buildSearchIndex(), q, canSee).slice(0, n).map((h) => h.entry.id);

describe('indeks menu ↔ kode web (anti-basi)', () => {
  const codeLinks = new Set<string>();
  const app = read('apps/web/src/App.tsx');
  for (const m of app.matchAll(/\{\s*to:\s*'(\/[a-z-]+)'/g)) codeLinks.add(m[1]!);
  for (const f of ['Settings', 'AI', 'Automation', 'Campaigns', 'Calendar']) {
    for (const m of read(`apps/web/src/pages/${f}.tsx`).matchAll(/<NavLink[^>]*?\bto="(\/[a-z-]+\/[a-z-]+)"/g)) codeLinks.add(m[1]!);
  }
  const pageTo = new Set(MENU_PAGES.map((p) => p.to));

  test('setiap tautan menu di kode punya entri indeks', () => {
    assert.ok(codeLinks.size >= 60, `hanya ${codeLinks.size} tautan terbaca`);
    assert.deepEqual([...codeLinks].filter((to) => !pageTo.has(to)).map((to) => `${to}: tambahkan ke MENU_PAGES (packages/shared/src/menu-index.ts)`), []);
  });
  test('tidak ada entri indeks yatim (rute sudah dihapus)', () => {
    const routes = read('apps/web/src/App.tsx');
    const orphans = [...pageTo].filter((to) => !codeLinks.has(to) && !routes.includes(`path="${to}`));
    assert.deepEqual(orphans, []);
  });
  test('id unik; setiap halaman punya deskripsi; sub-halaman punya jalur menu', () => {
    const ids = buildSearchIndex().map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const p of MENU_PAGES) {
      assert.ok(p.description.length >= 20, `${p.to}: deskripsi terlalu pendek`);
      if (p.to.split('/').length > 2) assert.ok(p.path.length >= 1, `${p.to}: jalur menu kosong`);
    }
  });
  test('izin entri sama dengan registry fitur (features.ts → menu)', () => {
    const byTo = new Map(MENU_PAGES.map((p) => [p.to, p]));
    const bad: string[] = [];
    for (const f of FEATURES) for (const m of f.menu ?? []) {
      const p = byTo.get(m.to);
      if (!p) bad.push(`${m.to}: tidak ada di indeks`);
      else if (m.perm && !p.perm.includes(m.perm as never)) bad.push(`${m.to}: registry ${m.perm}, indeks [${p.perm}]`);
      else if (!m.perm && p.perm.length) bad.push(`${m.to}: registry terbuka, indeks [${p.perm}]`);
    }
    assert.deepEqual(bad, []);
  });
  test('izin di Settings.tsx sama dengan indeks', () => {
    const s = read('apps/web/src/pages/Settings.tsx');
    const nav = s.slice(s.indexOf('<aside'), s.indexOf('</aside>'));
    const byTo = new Map(MENU_PAGES.map((p) => [p.to, p]));
    const bad: string[] = [];
    let prev = 0;
    for (const m of nav.matchAll(/<NavLink to="(\/settings\/[a-z-]+)"/g)) {
      const perms = [...nav.slice(prev, m.index).matchAll(/can\(me, '([a-z_.]+)'\)/g)].map((x) => x[1]!).sort();
      prev = m.index! + m[0].length;
      const idx = [...(byTo.get(m[1]!)?.perm ?? [])].sort();
      if (JSON.stringify(perms) !== JSON.stringify(idx)) bad.push(`${m[1]}: kode [${perms}] ≠ indeks [${idx}]`);
    }
    assert.deepEqual(bad, []);
  });
  test('setiap parameter Konfigurasi otomatis punya entri dengan deep link ?key=', () => {
    const settings = buildSearchIndex().filter((e) => e.kind === 'setting');
    assert.equal(settings.length, SETTINGS_REGISTRY.length);
    for (const d of SETTINGS_REGISTRY) {
      const e = settings.find((x) => x.id === `setting:${d.key}`);
      assert.ok(e, d.key);
      assert.equal(e.to, `/settings/config?key=${encodeURIComponent(d.key)}`);
      assert.equal(e.title, d.label);
      assert.ok(e.path.length === 3 && e.path[2], `${d.key}: jalur grup`);
    }
    assert.match(read('apps/web/src/pages/ConfigSettings.tsx'), /params\.get\('key'\)/);
  });
  test('aksi cepat menunjuk halaman terdaftar & niat ?do= yang benar-benar ditangani', () => {
    const src = ['Tasks', 'Catalog', 'Campaigns', 'Automation', 'AI', 'ContactFields', 'Integrations', 'Developer', 'Settings'].map((f) => read(`apps/web/src/pages/${f}.tsx`)).join('\n');
    const pageTo = new Set(MENU_PAGES.map((p) => p.to));
    for (const a of MENU_ACTIONS) {
      const [path, qs] = a.to.split('?');
      assert.ok(pageTo.has(path!), `${a.to}: halaman tidak terdaftar`);
      const intent = new URLSearchParams(qs).get('do')!;
      assert.ok(src.includes(`useDeepLink('${intent}'`), `${a.to}: niat ${intent} tidak ditangani`);
    }
  });
});

describe('pencarian', () => {
  test('nama menu, nama opsi, dan deskripsi', () => {
    assert.equal(top('inbox')[0], 'page:/inbox');
    assert.ok(top('jam tenang', ALL, 3).includes('setting:campaign.quietStartHour'));
    assert.ok(top('maks putaran pemanggilan alat').includes('setting:aitools.maxRounds'));
    // dari deskripsi saja (kata "round-robin" hanya ada di deskripsi Tim & routing)
    assert.ok(top('round robin', ALL, 5).includes('page:/settings/routing'));
  });
  test('sinonim ongkir ↔ pengiriman dan akhiran -nya', () => {
    const a = top('ongkir', ALL, 8);
    assert.ok(a.includes('setting:aitools.shipping') && a.includes('page:/settings/commerce'), a.join());
    const b = top('pengiriman', ALL, 8);
    assert.ok(b.includes('setting:aitools.shipping') || b.includes('page:/settings/commerce'), b.join());
    assert.ok(top('ongkirnya', ALL, 8).includes('setting:aitools.shipping'));
    assert.equal(stem('ongkirnya'), 'ongkir');
    assert.equal(stem('nya'), 'nya');
  });
  test('toleran salah ketik', () => {
    assert.equal(top('kontaak')[0], 'page:/contacts');
    assert.equal(top('inboxx')[0], 'page:/inbox');
    assert.ok(top('konfigurasii', ALL, 3).includes('page:/settings/config'));
    assert.ok(top('pipelien', ALL, 3).includes('page:/pipeline'));
    assert.equal(editDistance('abc', 'acb'), 1); // transposisi
  });
  test('semua kata harus cocok; kueri kosong/tak bermakna tidak menghasilkan apa pun', () => {
    assert.deepEqual(top('zzzxqv'), []);
    assert.deepEqual(top('   '), []);
    assert.deepEqual(top('inbox zzzxqv'), []);
  });
  test('menghormati izin: entri tanpa izin tidak pernah muncul', () => {
    const me = (permissions: string[]) => ({ permissions }) as unknown as Me;
    const none = (e: SearchEntry) => canSeeEntry(me([]), e);
    const ids = searchIndex(buildSearchIndex(), 'ongkir', none).map((h) => h.entry.id);
    assert.ok(!ids.includes('page:/settings/commerce') && !ids.includes('setting:aitools.shipping'), ids.join());
    const cfg = (e: SearchEntry) => canSeeEntry(me(['config.view']), e);
    assert.ok(searchIndex(buildSearchIndex(), 'ongkir', cfg).some((h) => h.entry.id === 'setting:aitools.shipping'));
    // izin "salah satu cukup" (Peran & izin)
    assert.ok(canSeeEntry(me(['users.manage']), MENU_PAGES.find((p) => p.to === '/settings/roles')!));
    // halaman tanpa izin selalu terlihat
    assert.ok(canSeeEntry(me([]), MENU_PAGES.find((p) => p.to === '/settings/profile')!));
  });
  test('menebalkan kata cocok (termasuk salah ketik) dan memotong cuplikan di sekitar kata', () => {
    const segs = highlight('Cek ongkir untuk pelanggan', ['ongkirnya']);
    assert.deepEqual(segs.filter((s) => s.hit).map((s) => s.text), ['ongkir']);
    assert.equal(segs.map((s) => s.text).join(''), 'Cek ongkir untuk pelanggan');
    const long = 'a'.repeat(40) + ' kalimat panjang sekali tanpa isi. '.repeat(6) + 'akhirnya ada kata ongkir di sini dan sesudahnya lagi.';
    const sn = snippet(long, ['ongkir'], 90);
    assert.match(sn, /ongkir/);
    assert.ok(sn.length < 120);
  });
});
