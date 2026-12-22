import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ALL_PERMISSIONS, deepLink, HINT_CODES, hint, readDeepLink, splitActions, textLinks, whoCan } from '@omni/shared';

describe('deep link', () => {
  test('menyusun dan membaca intent + prefill', () => {
    const url = deepLink('/calendar/types', 'new-type', { name: 'Demo online 30 menit', kind: 'online' });
    const search = new URLSearchParams(url.split('?')[1]);
    assert.equal(url.split('?')[0], '/calendar/types');
    assert.deepEqual(readDeepLink(search, 'new-type'), { name: 'Demo online 30 menit', kind: 'online' });
    assert.equal(readDeepLink(search, 'edit-type'), null);
  });
  test('parameter kosong dilewati', () => {
    assert.equal(deepLink('/tasks', 'new-task', { title: '', contactId: undefined }), '/tasks?do=new-task');
  });
});

describe('katalog petunjuk', () => {
  test('setiap kode punya pesan; setiap aksi punya tepat satu tujuan & izin yang dikenal', () => {
    for (const code of HINT_CODES) {
      const h = hint(code, { id: 'x1', name: 'Nama' });
      assert.equal(h.code, code);
      assert.ok(h.message.length > 5, code);
      for (const a of h.actions) {
        assert.ok(a.label, code);
        assert.equal(Number(!!a.to) + Number(!!a.run), 1, `${code}: ${a.label}`);
        if (a.to) assert.ok(a.to.startsWith('/'), `${code}: tautan harus di dalam aplikasi`);
        if (a.perm) assert.ok(ALL_PERMISSIONS.includes(a.perm), `${code}: ${a.perm}`);
      }
    }
  });
  test('aksi disaring menurut izin; tanpa izin disebut siapa yang bisa', () => {
    const h = hint('calendar.no_event_type');
    assert.equal(splitActions(h.actions, ['calendar.manage']).allowed.length, h.actions.length);
    const none = splitActions(h.actions, ['calendar.view']);
    assert.equal(none.allowed.length, 0);
    assert.equal(none.who, 'admin atau supervisor');
    assert.equal(whoCan('channels.configure'), 'admin');
  });
  test('ada aksi yang boleh → tidak perlu menyebut siapa', () => {
    const h = hint('ai.no_source');
    const r = splitActions(h.actions, ['ai.sources']);
    assert.equal(r.allowed.length, 1);
    assert.equal(r.who, null);
  });
});

describe('jalur menu di teks bebas', () => {
  test('"Kalender → Jenis acara" menjadi tautan', () => {
    const parts = textLinks('Buat di menu Kalender → Jenis acara.');
    assert.deepEqual(parts.map((p) => p.text), ['Buat di menu ', 'Kalender → Jenis acara', '.']);
    assert.equal(parts[1]!.to, '/calendar/types');
  });
  test('beberapa jalur dan teks tanpa jalur', () => {
    const parts = textLinks('Atur di Pengaturan → Notifikasi atau Pengaturan → Channel');
    assert.deepEqual(parts.filter((p) => p.to).map((p) => p.to), ['/settings/notifications', '/settings/channels']);
    assert.deepEqual(textLinks('Urgent → VIP → normal'), [{ text: 'Urgent → VIP → normal' }]);
  });
});
