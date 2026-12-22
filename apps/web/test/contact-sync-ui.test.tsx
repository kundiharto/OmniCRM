/** Render UI ADR-0040: kartu keputusan kontak baru & pratinjau sinkron. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { DecisionCard } from '../src/components/ContactDecision';
import { SyncPlanView, decisionsBody, initialDecisions, type Plan } from '../src/components/ContactSync';
import { ApiError } from '../src/lib/api';

const render = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);

const plan: Plan = {
  summary: { total: 3, create_local: 1, link: 1, duplicate_in_source: 1 },
  items: [
    { key: 'i:0', kind: 'create_local', matchedBy: null, local: null, remote: { name: 'Orang Baru', phones: ['+62811'], emails: [], company: null, labels: [] }, extras: ['6282'], warnings: [], defaultApply: true, changes: [{ field: 'name', local: null, remote: 'Orang Baru', kind: 'fill_local', default: 'remote' }] },
    { key: 'i:1', kind: 'link', matchedBy: 'nomor', local: { id: 'c1', name: 'Budi Lama', phone: '62812', email: null }, remote: { name: 'Budi Baru', phones: ['+62812'], emails: [], company: 'PT A', labels: [] }, extras: [], warnings: ['Kontak ini masih calon'], defaultApply: true, changes: [{ field: 'name', local: 'Budi Lama', remote: 'Budi Baru', kind: 'conflict', default: 'skip' }, { field: 'company', local: null, remote: 'PT A', kind: 'fill_local', default: 'remote' }] },
    { key: 'i:2', kind: 'duplicate_in_source', matchedBy: null, local: null, remote: { name: 'Ganda', phones: [], emails: [], company: null, labels: [] }, extras: [], warnings: ['Nomor/email yang sama muncul lebih dari sekali'], defaultApply: false, changes: [] },
  ],
};

describe('pratinjau sinkron', () => {
  test('konflik tidak terpilih ke "remote" secara bawaan; baris ganda tidak bisa dipilih', () => {
    const d = initialDecisions(plan);
    assert.equal(d['i:1']!.fields.name, 'skip');
    assert.equal(d['i:1']!.fields.company, 'remote');
    assert.equal(d['i:2']!.apply, false);
    assert.deepEqual(decisionsBody(d).map((x) => [x.key, x.apply]), [['i:0', true], ['i:1', true], ['i:2', false]]);
    const html = render(<SyncPlanView plan={plan} value={d} onChange={() => undefined} allowLocal={false} />);
    assert.match(html, /Kontak baru/);
    assert.match(html, /cocok lewat nomor/);
    assert.match(html, /berbeda di kedua sisi/);
    assert.match(html, /Nomor\/email tambahan tidak diimpor/);
    assert.doesNotMatch(html, /Pakai CRM \(kirim ke sumber\)/, 'impor saja tidak menawarkan kirim ke sumber');
    assert.match(html, /Pertahankan CRM/);
    assert.match(html, /Kontak ini masih calon/);
  });
  test('mode dua arah menawarkan "Pakai CRM"', () => {
    const html = render(<SyncPlanView plan={plan} value={initialDecisions(plan)} onChange={() => undefined} allowLocal />);
    assert.match(html, /Pakai CRM \(kirim ke sumber\)/);
  });
});

describe('kartu keputusan kontak baru', () => {
  test('calon kontak: tambah, gabung, abaikan, bukan pelanggan', () => {
    const html = render(<DecisionCard contact={{ id: 'c1', name: null, channelDisplayName: 'Budi WA', phone: '6281', verificationStatus: 'pending' }} />);
    assert.match(html, /Kontak baru — belum ada di daftar kontak/);
    assert.match(html, /Budi WA/);
    assert.match(html, /Tambah sebagai kontak baru/);
    assert.match(html, /Gabungkan ke kontak yang ada/);
    assert.match(html, /Abaikan \/ spam/);
    assert.match(html, /Bukan pelanggan/);
    assert.doesNotMatch(html, /Setujui/);
  });
  test('dibuat otomatis → ada "Setujui"', () => {
    const html = render(<DecisionCard contact={{ id: 'c1', name: 'Rudi', channelDisplayName: 'Rudi', phone: '6281', verificationStatus: 'needs_review' }} />);
    assert.match(html, /perlu ditinjau/);
    assert.match(html, /Setujui/);
    assert.match(html, /Lengkapi data/);
  });
  test('ApiError membawa data duplikat dari server', () => {
    const e = new ApiError(409, 'sudah ada', undefined, { duplicateOf: { id: 'x', name: 'A' } });
    assert.deepEqual(e.data, { duplicateOf: { id: 'x', name: 'A' } });
  });
});
