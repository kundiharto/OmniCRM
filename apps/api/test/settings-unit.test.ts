/** Registry & aturan murni Konfigurasi Terpusat (ADR-0036) — tanpa DB/jaringan. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SETTINGS_REGISTRY, SETTING_BY_KEY, SETTING_GROUPS, LINKED_SETTINGS, ALL_PERMISSIONS, coerceSetting, matchesSetting, renderImpact, resolveSetting } from '@omni/shared';
import { nextAllowed } from '../src/services/quiet-hours.ts';

describe('integritas registry', () => {
  test('kunci unik, format modul.nama, grup terdaftar', () => {
    const keys = SETTINGS_REGISTRY.map((d) => d.key);
    assert.equal(new Set(keys).size, keys.length);
    const groups = new Set(SETTING_GROUPS.map((g) => g.id));
    for (const d of SETTINGS_REGISTRY) {
      assert.match(d.key, /^[a-z]+\.[A-Za-z0-9]+$/, d.key);
      assert.ok(groups.has(d.group), `${d.key}: grup ${d.group}`);
      assert.ok(d.label && d.description, d.key);
    }
    for (const l of LINKED_SETTINGS) assert.ok(groups.has(l.group), l.label);
  });

  test('bawaan lolos validasinya sendiri & berada dalam rentang', () => {
    for (const d of SETTINGS_REGISTRY) {
      const r = coerceSetting(d, d.default);
      assert.ok(r.ok, d.key);
      assert.equal(r.ok && r.value, d.default, d.key);
      assert.equal(r.ok && r.clamped, false, d.key);
      if (d.type === 'number') assert.ok(d.min !== undefined && d.max !== undefined && d.min <= d.max, `${d.key} butuh min/maks`);
    }
  });

  test('izin yang dirujuk ada di katalog izin', () => {
    const all = new Set<string>(ALL_PERMISSIONS);
    assert.ok(all.has('config.view') && all.has('config.manage'));
    for (const d of SETTINGS_REGISTRY) if (d.perm) assert.ok(all.has(d.perm), d.key);
    for (const l of LINKED_SETTINGS) if (l.perm) assert.ok(all.has(l.perm), l.label);
  });

  test('tidak ada parameter rahasia/keamanan inti di registry', () => {
    for (const d of SETTINGS_REGISTRY) assert.doesNotMatch(d.key, /secret|token|password|apikey|encrypt|egress|ssrf|cookie|session/i, d.key);
  });
});

describe('validasi & penjepitan', () => {
  const d = SETTING_BY_KEY.get('campaign.freqCapPerWeek')!;
  test('angka dijepit ke rentang & dibulatkan', () => {
    assert.deepEqual(coerceSetting(d, 9999), { ok: true, value: 50, clamped: true });
    assert.deepEqual(coerceSetting(d, -5), { ok: true, value: 1, clamped: true });
    assert.deepEqual(coerceSetting(d, 4.4), { ok: true, value: 4, clamped: true });
    assert.deepEqual(coerceSetting(d, 5), { ok: true, value: 5, clamped: false });
  });
  test('tipe salah ditolak', () => {
    assert.equal(coerceSetting(d, '5').ok, false);
    assert.equal(coerceSetting(d, NaN).ok, false);
    assert.equal(coerceSetting(d, null).ok, false);
  });
  test('teks: wajib STOP, dipangkas, tidak boleh kosong', () => {
    const t = SETTING_BY_KEY.get('msg.optInThanks')!;
    assert.equal(coerceSetting(t, 'Terima kasih ya').ok, false);
    assert.equal(coerceSetting(t, '   ').ok, false);
    const r = coerceSetting(t, `Halo! balas stop untuk berhenti ${'x'.repeat(500)}`);
    assert.ok(r.ok && (r.value as string).length === 300 && r.clamped);
  });
  test('resolveSetting: nilai rusak/kosong jatuh ke bawaan', () => {
    assert.equal(resolveSetting(d, undefined), 3);
    assert.equal(resolveSetting(d, 'abc'), 3);
    assert.equal(resolveSetting(d, 7), 7);
    assert.equal(resolveSetting(d, 7, 9), 7);
    assert.equal(resolveSetting(d, null, 9), 9);
  });
  test('pencarian & pratinjau dampak', () => {
    assert.ok(matchesSetting(d, 'promosi'));
    assert.ok(matchesSetting(d, 'kampanye'));
    assert.ok(!matchesSetting(d, 'tidak-ada-xyz'));
    assert.match(renderImpact(d, 5) ?? '', /5 pesan promosi/);
  });
});

describe('nextAllowed (jam tenang dapat dikonfigurasi)', () => {
  const at = (iso: string) => new Date(iso);
  test('bawaan 21–08 (WIB): 22:00 WIB tunda sampai 08:00', () => {
    const n = at('2026-01-05T15:00:00Z'); // 22:00 WIB
    const r = nextAllowed('Asia/Jakarta', 21, 8, n);
    assert.ok(r.getTime() > n.getTime());
    assert.equal(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Jakarta' }).format(r), '08');
  });
  test('siang hari tidak ditunda; mulai=selesai berarti tanpa jam tenang', () => {
    const noon = at('2026-01-05T05:00:00Z'); // 12:00 WIB
    assert.equal(nextAllowed('Asia/Jakarta', 21, 8, noon).getTime(), noon.getTime());
    const night = at('2026-01-05T17:00:00Z'); // 00:00 WIB
    assert.equal(nextAllowed('Asia/Jakarta', 10, 10, night).getTime(), night.getTime());
  });
  test('jam tenang bergeser (22–06): 21:00 boleh, 23:00 ditunda', () => {
    assert.equal(nextAllowed('Asia/Jakarta', 22, 6, at('2026-01-05T14:00:00Z')).getTime(), at('2026-01-05T14:00:00Z').getTime());
    assert.ok(nextAllowed('Asia/Jakarta', 22, 6, at('2026-01-05T16:00:00Z')).getTime() > at('2026-01-05T16:00:00Z').getTime());
  });
});
