/** Format persis pil & kartu serah terima di chat (ADR-0049). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { HANDOVER_REASONS, handoverPillText, handoverTitle } from '@omni/shared';
import { HandoverCardView, HandoverPill, handoverCardOf, isHandoverPill } from '../src/components/Handover';
import type { Conversation, Me, Message } from '../src/lib/api';

const at = new Date(2026, 0, 5, 10, 32).toISOString();
const msg = (over: Partial<Message>) => ({ id: 'm1', createdAt: at, isPrivateNote: true, meta: {}, body: null, ...over }) as unknown as Message;
const conv = (over: Partial<Conversation> = {}) => ({ id: 'c1', status: 'open', assignee: null, ...over }) as unknown as Conversation;
const me = (permissions: string[]) => ({ id: 'u1', name: 'Rina', permissions }) as unknown as Me;
const render = (node: React.ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('serah terima di chat', () => {
  test('pil: teks persis + jam', () => {
    const m = msg({ body: handoverPillText(HANDOVER_REASONS.user_requested_human), meta: { handoverEvent: { reasonCode: 'user_requested_human' } } });
    assert.ok(isHandoverPill(m));
    assert.equal(text(render(<HandoverPill m={m} />)), '🤖→👤 Diserahkan ke manusia: Pelanggan meminta dilayani staf 10.32');
  });
  const card = { title: handoverTitle('Rina', 'eskalasi AI: Keluhan pelanggan terdeteksi'), need: 'Tukar ukuran', status: 'Pesanan ORD-1 dikirim', sentiment: 'frustrasi', by: 'ai' };
  test('kartu: judul, Kebutuhan, Status, Sentimen, dan tombol sesuai izin', () => {
    const m = msg({ meta: { handoverSummary: card } });
    assert.ok(handoverCardOf(m));
    const out = text(render(<HandoverCardView m={m} me={me(['inbox.update', 'tickets.manage'])} conversation={conv()} />));
    assert.equal(out, '🤝 Ringkasan handover Hanya tim 10.32 🤝 Handover ke Rina (eskalasi AI: Keluhan pelanggan terdeteksi) Kebutuhan: Tukar ukuran Status: Pesanan ORD-1 dikirim Sentimen: frustrasi Ambil alih Buat tiket');
    assert.doesNotMatch(render(<HandoverCardView m={m} me={me([])} conversation={conv()} />), /<button/);
  });
  test('sudah ditangani sendiri → tanpa Ambil alih; selesai → tanpa tombol', () => {
    const m = msg({ meta: { handoverSummary: card } });
    const mine = render(<HandoverCardView m={m} me={me(['inbox.update'])} conversation={conv({ assignee: { id: 'u1', name: 'Rina' } })} />);
    assert.match(mine, /Anda yang menangani/);
    assert.doesNotMatch(mine, /Ambil alih/);
    assert.doesNotMatch(render(<HandoverCardView m={m} me={me(['inbox.update'])} conversation={conv({ status: 'resolved' })} />), /<button|<footer/);
  });
  test('kartu lama tanpa judul & sentimen kosong tetap tampil', () => {
    const m = msg({ meta: { handoverSummary: { need: 'Tanya stok', status: 'Baru' } } });
    const out = text(render(<HandoverCardView m={m} me={me([])} conversation={conv()} />));
    assert.match(out, /🤝 Handover ke tim Kebutuhan: Tanya stok Status: Baru Sentimen: tidak diketahui/);
  });
});
