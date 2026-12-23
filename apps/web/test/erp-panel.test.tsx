/** Tampilan panel ERP per peran, pemilih kontak, dan pesan kendala (ADR-0051). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ErpPanel, ErpProblem } from '@omni/shared';
import { ErpPanelView } from '../src/components/ErpPanel';
import type { Me } from '../src/lib/api';

const nothing = () => undefined;
function render(data: ErpPanel, permissions: string[] = []) {
  const me = { id: 'u1', email: 'rina@contoh.co.id', permissions } as unknown as Me;
  const qc = new QueryClient();
  qc.setQueryData(['me'], me);
  return renderToStaticMarkup(<QueryClientProvider client={qc}><MemoryRouter><ErpPanelView data={data} me={me} onReload={nothing} onPick={nothing} onDraft={nothing} /></MemoryRouter></QueryClientProvider>);
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const ready = (over: Partial<Extract<ErpPanel, { state: 'ready' }>> = {}): ErpPanel => ({
  state: 'ready', contact: { id: 1, name: 'Budi Santoso', company: 'PT Maju Jaya' }, canChangeContact: false, views: ['summary'], actions: [],
  summary: [
    { number: 'INV/0001', type: 'invoice', total: 12_500_000, residual: 4_000_000, currency: 'IDR', dueDate: '2020-01-10', status: 'partial' },
    { number: 'S00077', type: 'quotation', total: 7_000_000, residual: null, currency: 'IDR', dueDate: '2020-01-15', status: 'quotation' },
  ],
  quotations: [], inquiries: [], hasMore: false, fetchedAt: '2026-12-23T03:00:00.000Z', ...over,
});

describe('panel ERP', () => {
  test('CS murni: nomor, total, sisa, jatuh tempo, status; tanpa bagian Sales, tombol, atau tautan', () => {
    const html = render(ready());
    const t = text(html);
    for (const part of ['INV/0001', 'Rp 12.500.000', 'Sisa Rp 4.000.000', 'Jatuh tempo 10 Jan 2020 · lewat', 'Dibayar sebagian', 'S00077 Penawaran Total penawaran Rp 7.000.000 Berlaku sampai 15 Jan 2020']) assert.ok(t.includes(part), `${part} ← ${t}`);
    assert.equal(t.match(/lewat/g)?.length, 1, 'hanya faktur yang bisa lewat jatuh tempo');
    assert.doesNotMatch(t, /Inquiry|Draft|Belum ada penawaran/);
    assert.doesNotMatch(html, /<a /);
  });
  test('merangkap Sales: penawaran, inquiry, dan kedua tombol draf', () => {
    const html = render(ready({ views: ['summary', 'sales'], actions: ['inquiry', 'quotation'], quotations: [{ number: 'S00041', date: null, total: 5_000_000, currency: 'IDR', validUntil: null, status: 'sent', url: 'https://erp.contoh.co.id/odoo/sales/1' }] }));
    const t = text(html);
    for (const part of ['Buat Draft Inquiry', 'Buat Draft Quotation', 'S00041', 'Terkirim', 'Belum ada inquiry']) assert.ok(t.includes(part), `${part} ← ${t}`);
    assert.match(html, /href="https:\/\/erp\.contoh\.co\.id\/odoo\/sales\/1" target="_blank" rel="noopener noreferrer"/);
  });
  test('ambigu: kandidat tampil, transaksi tidak', () => {
    const t = text(render({ state: 'ambiguous', matchCount: 3, candidates: [{ id: 201, name: 'Sari Dewi', company: 'CV Sinar' }, { id: 202, name: 'Toko Sinar', company: null }] }));
    assert.match(t, /cocok dengan 3 kontak.*Sari Dewi CV Sinar · ID 201.*Tanpa perusahaan · ID 202.*1 kontak lain/);
    assert.doesNotMatch(t, /Rp|Total/);
  });
  test('belum dipetakan: menyebut admin mapping dan akun yang harus dipasangkan', () => {
    assert.match(text(render({ state: 'problem', problem: 'unmapped' })), /belum dipetakan.*Hubungi admin mapping.*rina@contoh\.co\.id.*Coba lagi/);
  });
  test('setiap kendala punya penjelasan; tautan pengaturan hanya untuk yang berhak', () => {
    for (const problem of ['disabled', 'no_identity', 'unmapped', 'no_access', 'no_match', 'misconfigured', 'unavailable'] satisfies ErpProblem[]) assert.ok(text(render({ state: 'problem', problem })).length > 40, problem);
    assert.doesNotMatch(render({ state: 'problem', problem: 'misconfigured' }), /settings\/erp/);
    assert.match(render({ state: 'problem', problem: 'misconfigured' }, ['developers.manage']), /href="\/settings\/erp"/);
  });
});
