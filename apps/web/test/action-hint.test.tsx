/** Render petunjuk yang bisa diklik (ADR-0034): tautan, izin, dan jalur menu di teks. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ActionHint, ErrorHint, LinkedText } from '../src/components/ActionHint';
import { Empty } from '../src/components/ui';
import { api, ApiError } from '../src/lib/api';
import { toastError, useUi } from '../src/lib/store';
import { hint } from '@omni/shared';

function render(node: ReactNode, permissions: string[] = []) {
  const qc = new QueryClient();
  qc.setQueryData(['me'], { id: 'u1', permissions });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ActionHint', () => {
  test('punya izin → tautan ke form dengan nilai awal', () => {
    const html = render(<ActionHint code="calendar.no_event_type" />, ['calendar.manage']);
    assert.match(html, /href="\/calendar\/types\?do=new-type&amp;name=Demo\+online\+30\+menit"/);
    assert.match(html, /Buat jenis acara/);
  });
  test('tanpa izin → tanpa tautan, disebut siapa yang bisa', () => {
    const html = render(<ActionHint code="calendar.no_event_type" />, ['calendar.view']);
    assert.doesNotMatch(html, /href=/);
    assert.match(html, /Minta admin atau supervisor untuk: buat jenis acara\./);
  });
  test('nama di dalam label aksi tidak ikut dikecilkan', () => {
    const html = render(<ActionHint actions={[{ label: 'Aktifkan "Demo Online"', run: 'calendar.activate_type', perm: 'calendar.manage' }]}>x</ActionHint>, []);
    assert.match(html, /untuk: aktifkan &quot;Demo Online&quot;/);
  });
  test('error dari server dengan petunjuk menampilkan tombol aksinya', () => {
    const h = hint('channel.wa_disconnected', { id: 'c1', name: 'CS' });
    const html = render(<ErrorHint error={new ApiError(409, h.message, h)} />, ['channels.operate', 'channels.view']);
    assert.match(html, /Hubungkan sekarang/);
    assert.match(html, /href="\/settings\/channels\?focus=c1"/);
  });
});

describe('teks & empty state', () => {
  test('jalur menu menjadi tautan hanya bila boleh', () => {
    const text = 'Buat di Kalender → Jenis acara.';
    assert.match(render(<LinkedText text={text} />, ['calendar.view']), /<a[^>]+href="\/calendar\/types"/);
    assert.doesNotMatch(render(<LinkedText text={text} />, []), /href=/);
  });
  test('Empty menampilkan tombol aksi', () => {
    const html = render(<Empty icon={<i />} title="Belum ada produk" actions={[{ label: 'Tambah produk', onClick: () => undefined, perm: 'catalog.manage' }]} />, ['catalog.manage']);
    assert.match(html, /<button[^>]*>Tambah produk<\/button>/);
  });
});

describe('klien API', () => {
  test('hint dari respons error diteruskan ke toast', async () => {
    const h = hint('ai.no_source');
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: h.message, hint: h }), { status: 409 })) as typeof fetch;
    const realTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
    try {
      const err = await api('/x').then(() => null, (e: ApiError) => e);
      assert.equal(err?.hint?.code, 'ai.no_source');
      toastError(err);
      assert.deepEqual(useUi.getState().toasts.at(-1)?.actions, h.actions);
    } finally {
      globalThis.fetch = realFetch;
      globalThis.setTimeout = realTimeout;
    }
  });
});
