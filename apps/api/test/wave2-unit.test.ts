/** Fase 30 (ADR-0038): logika murni — deteksi komplain, klasifikasi sumber kunjungan, event kustom, pemilihan agen, ekstraksi dokumen. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { classifyVisit, detectComplaint, sanitizeProps, ticketNumber } from '@omni/shared';
import { pickAgent, type AgentRow } from '../../../packages/ai/src/agents.ts';
import { detectDocKind, extractText } from '../src/services/doc-extract.ts';

const DOCX = 'UEsDBBQAAAAIAJVGjV3MVIwQ4AAAAJwBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbH2Qy07DMBBFf8XyFsUTukAIJekCyhJYlA+w7Eli4Zc8bil/z6QtXaDC0r6PM7rd+hC82GMhl2Ivb1UrBUaTrItTL9+3z829XA/d9isjCbZG6uVca34AIDNj0KRSxsjKmErQlZ9lgqzNh54QVm17BybFirE2demQQ/eEo975KjYH/j5hC3qS4vFkXFi91Dl7Z3RlHfbR/qI0Z4Li5NFDs8t0wwYJVwmL8jfgnHvlHYqzKN50qS86sAs+U7Fgk9kFTqr/a67cmcbRGbzkl7ZckkEiHjh4dVGCdvHnfjjOPXwDUEsDBBQAAAAIAJVGjV02V97cogAAABgBAAALAAAAX3JlbHMvLnJlbHONzzsOwjAMBuCrRN6pCwNCqGkXhNQVlQNEiZtGNA8l4XV7MjBQxMBo+/dnuekedmY3isl4x2Fd1cDISa+M0xzOw3G1g65tTjSLXBJpMiGxsuIShynnsEdMciIrUuUDuTIZfbQilzJqDEJehCbc1PUW46cBS5P1ikPs1RrY8Az0j+3H0Ug6eHm15PKPE1+JIouoKXO4+6hQvdtVYQHbBhcvti9QSwMEFAAAAAgAlUaNXcEKjjm/AAAAHgEAABEAAAB3b3JkL2RvY3VtZW50LnhtbG2PQU7FMAxEr2JlT1NYIFS1/bvPAYADuEloozZOZCe/cHsSJISE2LyR5ZmRPV4+wgE3x+IjTeq+6xU4MtF6Wif19nq9e1KXeTwHG00JjjJUP8lwTmrLOQ1ai9lcQOliclR375ED5jryqs/INnE0TqTWhUM/9P2jDuhJtcol2s+mqYEb8vyMjCQeasyWHXYMHhbHB+4FBHOBjFuhbtTN3MjfTH97XhzfvMDKmKtYD+JCQTC4IK3/xfXPPfr31/kLUEsBAhQDFAAAAAgAlUaNXcxUjBDgAAAAnAEAABMAAAAAAAAAAAAAAIABAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAMUAAAACACVRo1dNlfe3KIAAAAYAQAACwAAAAAAAAAAAAAAgAERAQAAX3JlbHMvLnJlbHNQSwECFAMUAAAACACVRo1dwQqOOb8AAAAeAQAAEQAAAAAAAAAAAAAAgAHcAQAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAMAAwC5AAAAygIAAAAA';
const PDF = 'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA4OSA+PgpzdHJlYW0KQlQgL0YxIDE4IFRmIDcyIDcyMCBUZCAoSmFtIGxheWFuYW4gcGVsYW5nZ2FuIDA5LjAwIHNhbXBhaSAxNy4wMCBzZXRpYXAgaGFyaSBrZXJqYSkgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDAzODAgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0NTAKJSVFT0Y=';

describe('Deteksi komplain', () => {
  test('urgent / high / bukan', () => {
    assert.equal(detectComplaint('Saya mau refund, barang rusak')?.priority, 'urgent');
    assert.equal(detectComplaint('Ini penipuan ya!')?.priority, 'urgent');
    assert.equal(detectComplaint('Barang belum sampai sudah seminggu')?.priority, 'high');
    assert.equal(detectComplaint('Saya kecewa dengan layanannya')?.priority, 'high');
    assert.equal(detectComplaint('Halo, ada stok warna hitam?'), null);
    assert.equal(detectComplaint('Terima kasih banyak ya'), null);
    assert.equal(detectComplaint(''), null);
    assert.equal(detectComplaint(null), null);
  });
  test('nomor tiket', () => { assert.equal(ticketNumber(7), 'TKT-0007'); assert.equal(ticketNumber(12345), 'TKT-12345'); });
});

describe('Klasifikasi sumber kunjungan', () => {
  const c = (url: string, referrer = '', host = 'toko.com') => classifyVisit({ url, referrer, host });
  test('urutan prioritas', () => {
    assert.equal(c('https://toko.com/?utm_source=ig&utm_medium=bio&utm_campaign=promo').source, 'utm');
    assert.equal(c('https://toko.com/?utm_source=fb&utm_medium=cpc').source, 'ads');
    assert.equal(c('https://toko.com/?fbclid=abc').source, 'ads');
    assert.equal(c('https://toko.com/', 'https://chatgpt.com/').source, 'ai');
    assert.equal(c('https://toko.com/', 'https://www.google.com/').source, 'organic');
    assert.equal(c('https://toko.com/', 'https://l.instagram.com/x').source, 'social');
    assert.equal(c('https://toko.com/', 'https://blogorang.com/review').source, 'referral');
    assert.equal(c('https://toko.com/', 'https://toko.com/lain').source, 'direct'); // navigasi internal bukan rujukan
    assert.equal(c('https://toko.com/').source, 'direct');
    assert.equal(c('bukan-url', '', undefined as never).source, 'direct');
  });
  test('UTM terbaca & dipangkas', () => {
    const r = c('https://toko.com/?utm_source=ig&utm_campaign=' + 'x'.repeat(200));
    assert.equal(r.utm.source, 'ig');
    assert.equal(r.utm.campaign!.length, 80);
    assert.equal(r.utm.medium, undefined);
  });
});

describe('Event kustom', () => {
  test('menerima ≤10 properti bertipe; menolak sisanya', () => {
    assert.deepEqual(sanitizeProps({ nilai: 150000, vip: true, kota: 'Bandung' }), { ok: true, props: { nilai: 150000, vip: true, kota: 'Bandung' } });
    assert.deepEqual(sanitizeProps(undefined), { ok: true, props: {} });
    assert.equal(sanitizeProps(Object.fromEntries(Array.from({ length: 11 }, (_, i) => ['p' + i, i]))).ok, false);
    assert.equal(sanitizeProps({ a_b: { x: 1 } }).ok, false);
    assert.equal(sanitizeProps({ 'Nama Salah': 1 }).ok, false);
    assert.equal(sanitizeProps([1]).ok, false);
    const long = sanitizeProps({ teks: 'y'.repeat(300) });
    assert.ok(long.ok && (long.props.teks as string).length === 100);
  });
});

describe('Pemilihan agen spesialis', () => {
  const mk = (o: Partial<AgentRow>): AgentRow => ({ id: o.id ?? 'a', workspaceId: 'w', name: o.name ?? 'A', role: 'custom', persona: '', tone: '', replyLength: 'short', instructions: '', forbiddenTopics: '', handoverRules: '', intents: [], keywords: [], kbDocumentIds: [], channelIds: [], priority: 100, active: true, createdAt: new Date(), updatedAt: new Date(), ...o });
  const sales = mk({ id: 's', name: 'Sales', keywords: ['harga', 'stok'], intents: ['produk'], priority: 10 });
  const support = mk({ id: 'p', name: 'Support', intents: ['komplain_teknis'], keywords: ['rusak'], priority: 20 });
  const q = (text: string, intent: string | null = null, channelId = 'c1') => ({ text, intent, channelId });
  test('kata kunci, niat, prioritas, fallback', () => {
    assert.equal(pickAgent([sales, support], q('Berapa HARGA paketnya?'))?.id, 's');
    assert.equal(pickAgent([sales, support], q('tolong', 'komplain_teknis'))?.id, 'p');
    assert.equal(pickAgent([sales, support], q('harga barang rusak'))?.id, 's'); // prioritas lebih kecil menang
    assert.equal(pickAgent([sales, support], q('halo selamat pagi')), null);
  });
  test('nonaktif & batasan channel dihormati', () => {
    assert.equal(pickAgent([{ ...sales, active: false }], q('harga')), null);
    assert.equal(pickAgent([{ ...sales, channelIds: ['c2'] }], q('harga', null, 'c1')), null);
    assert.equal(pickAgent([{ ...sales, channelIds: ['c1'] }], q('harga', null, 'c1'))?.id, 's');
  });
});

describe('Ekstraksi dokumen pengetahuan', () => {
  test('deteksi dari isi, bukan nama', () => {
    assert.equal(detectDocKind('x.txt', Buffer.from('%PDF-1.4 ...')), 'pdf');
    assert.equal(detectDocKind('x.docx', Buffer.from('PK\u0003\u0004rest')), 'docx');
    assert.equal(detectDocKind('x.txt', Buffer.from('halo')), 'text');
    assert.equal(detectDocKind('x.txt', Buffer.from([0x68, 0, 0x69])), null); // biner menyamar txt
    assert.equal(detectDocKind('x.exe', Buffer.from('MZ')), null);
    assert.equal(detectDocKind('x.docx', Buffer.from('bukan zip')), null);
  });
  test('TXT, DOCX, dan PDF dibaca', async () => {
    assert.match((await extractText('a.md', Buffer.from('# Judul\r\n\r\n\r\n\r\nIsi   dokumen'))).text, /^# Judul\n\nIsi dokumen$/);
    assert.match((await extractText('a.docx', Buffer.from(DOCX, 'base64'))).text, /Garansi produk kami berlaku satu tahun\.\s+Servis gratis/);
    const pdf = await extractText('a.pdf', Buffer.from(PDF, 'base64'));
    assert.equal(pdf.pages, 1);
    assert.match(pdf.text, /Jam layanan pelanggan 09\.00 sampai 17\.00/);
  });
  test('berkas rusak → galat jelas, bukan crash', async () => {
    await assert.rejects(() => extractText('a.pdf', Buffer.from('%PDF-1.4 rusak')), /Gagal membaca dokumen/);
    await assert.rejects(() => extractText('a.zip', Buffer.from('PK')), /Format tidak didukung/);
  });
});
