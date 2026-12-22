import { createHash } from 'node:crypto';
import { AiError, type ChatRequest, type ChatResult, type LlmAdapter } from '../types.ts';

/**
 * Adapter tiruan untuk pengujian deterministik (ADR-0007). Perilaku dikendalikan Model ID:
 *  mock · mock:slow · mock:timeout · mock:429 · mock:500 · mock:401 · mock:quota · mock:invalid · mock:refuse
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function lastUser(req: ChatRequest) {
  return [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
}

/** Vektor bag-of-words 64 dimensi (hash) — cukup untuk menguji jalur embedding. */
export function mockEmbedding(text: string, dims = 64): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const h = createHash('md5').update(w).digest();
    v[h[0]! % dims]! += 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

/** Tombol AI Smart CRM (ADR-0031) — heuristik deterministik dari isi permintaan. */
function smartCrm(prompt: string) {
  const body = prompt.split(/\n(?:Teks|Judul):/)[1] ?? prompt;
  if (prompt.includes('"contact_fields"')) {
    const address = /Alamat: (.+)/.exec(body)?.[1]?.split(',').map((x) => x.trim()) ?? [];
    return {
      contact_fields: {
        name: /saya ([A-Z][a-z]+)/.exec(body)?.[1] ?? '',
        company: /^(?:PT|CV) .+$/m.exec(body)?.[0] ?? '',
        email: /[\w.-]+@[\w.-]+\.\w+/.exec(body)?.[0] ?? '',
        street: address[0] ?? '',
        district: address[1] ?? '',
        city: address[2] ?? '',
        province: (address[3] ?? '').replace(/\s*\d{5}$/, ''),
        postalCode: /\b\d{5}\b/.exec(address.join(' '))?.[0] ?? '',
      },
    };
  }
  if (prompt.includes('"summary_points"')) return { summary_points: ['Kebutuhan: bertanya soal produk', 'Status: menunggu jawaban', 'Berikutnya: kirim penawaran'] };
  if (prompt.includes('"variations"')) {
    const name = /Nama pelanggan: ([^\n]*)/.exec(prompt)?.[1] ?? '';
    return { variations: [`Halo ${name}, semoga harinya menyenangkan!`, `Selamat siang ${name}, kami ingin menyapa.`, `Hai ${name}, apa kabar?`] };
  }
  if (prompt.includes('"task_drafts"')) {
    const today = /Hari ini (\d{4}-\d{2}-\d{2})/.exec(prompt)?.[1] ?? '2030-01-01';
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
    return {
      task_drafts: body.split('\n').filter((l) => l.trim().startsWith('-')).map((l) => {
        const raw = l.replace(/^\s*-\s*/, '');
        return { title: raw.replace(/\s*besok\s*/i, ' ').trim(), due_local: /besok/i.test(raw) ? `${tomorrow} 09:00` : '', priority: 'normal' };
      }),
    };
  }
  // Smart Calendar (ADR-0032)
  if (prompt.includes('"meeting_brief"')) return { meeting_brief: { summary: ['Pelanggan menanyakan produk', 'Menunggu penjelasan lebih lanjut'], questions: ['Berapa jumlah pengguna?'] } };
  if (prompt.includes('"time_windows"')) {
    const today = /Hari ini (\d{4}-\d{2}-\d{2})/.exec(prompt)?.[1] ?? '2030-01-01';
    const names = ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'];
    const times: Record<string, [string, string]> = { pagi: ['08:00', '11:00'], siang: ['11:00', '15:00'], sore: ['15:00', '18:00'] };
    const windows = [...(prompt.split('\nPesan pelanggan:')[1] ?? '').toLowerCase().matchAll(/(minggu|senin|selasa|rabu|kamis|jumat|sabtu) (pagi|siang|sore)/g)].map((m) => {
      const base = new Date(`${today}T00:00:00Z`);
      const ahead = (names.indexOf(m[1]!) - base.getUTCDay() + 7) % 7 || 7;
      return { date: new Date(base.getTime() + ahead * 86400_000).toISOString().slice(0, 10), from: times[m[2]!]![0], to: times[m[2]!]![1] };
    });
    return { time_windows: windows };
  }
  if (prompt.includes('"day_plan"')) return { day_plan: [...prompt.matchAll(/^id=([0-9a-f-]{36})/gm)].map((m, i) => ({ id: m[1], minutes: 30, reason: i ? 'Setelah yang mendesak' : 'Paling mendesak' })) };
  return { task_steps: ['Kumpulkan kebutuhan', 'Susun rencana', 'Siapkan bahan', 'Kerjakan', 'Periksa hasil'] };
}

export const mockAdapter: LlmAdapter = {
  kind: 'mock',
  label: 'Mock (uji coba)',
  capabilities: { json: true, embeddings: true },

  async chat(req, src, ctx): Promise<ChatResult> {
    const started = Date.now();
    const mode = src.modelId.split(':')[1] ?? '';
    if (mode === 'timeout') {
      await sleep(ctx.timeoutMs + 50);
      throw new AiError('transient', `Timeout setelah ${ctx.timeoutMs} ms`);
    }
    if (mode === 'slow') await sleep(1500);
    if (mode === '429') throw new AiError('rate_limited', 'Rate limit (mock)', 429, 30_000);
    if (mode === '500') throw new AiError('transient', 'Server error (mock)', 500);
    if (mode === '401') throw new AiError('auth', 'API key tidak valid (mock)', 401);
    if (mode === 'quota') throw new AiError('quota_exhausted', 'Kuota habis (mock)', 429);
    if (mode === 'refuse') throw new AiError('refused', 'Permintaan ditolak (mock)', 200, undefined, true);
    const lastLine = lastUser(req).split('\n').filter((l) => l.startsWith('Pelanggan:')).pop()?.replace(/^Pelanggan:\s*/, '');
    const q = (lastLine ?? lastUser(req)).slice(0, 120);
    let text: string;
    if (mode === 'invalid') text = 'ini bukan json';
    else if (mode === 'tools' && req.json && /Jawab HANYA JSON valid/.test(lastUser(req)) && /"actions"/.test(lastUser(req))) {
      // Uji Function Calling (ADR-0039): memicu alat dari kalimat pelanggan; setelah hasil alat ada → menjawab merangkum hasil
      const u = lastUser(req);
      const res = /Hasil alat \(data dari sistem[^\n]*\n([\s\S]*?)\nGunakan hasil ini/.exec(u)?.[1];
      const call = (name: string, args: Record<string, unknown>) => JSON.stringify({ reply: null, handover: false, reason: null, actions: [{ type: 'tool', name, args }] });
      let m: RegExpExecArray | null;
      if (res) text = JSON.stringify({ reply: `Hasil: ${res.replace(/\s+/g, ' ').slice(0, 400)}`, handover: false, reason: null, actions: [] });
      else if ((m = /ongkir (\d+) ([a-z ]+?) ke (.+)/i.exec(q))) text = call('cek_ongkir', { tujuan: m[3]!.trim(), produk: [{ nama: m[2]!.trim(), jumlah: Number(m[1]) }] });
      else if (/ongkir|ongkos kirim|biaya kirim|kirim ke/i.test(q)) {
        const full = (lastLine ?? lastUser(req)).slice(0, 400);
        // Meniru model yang baik: ambil berat (kg) & tujuan dari kalimat; tanpa produk. Yang kosong dikirim kosong → alat meminta klarifikasi
        const kg = /(\d+(?:[.,]\d+)?)\s*kg\b/i.exec(full)?.[1];
        const dest = /(?:ongkir ke|kirim ke(?: tempatku| alamat)?)\s+(.+?)(?:\s+(?:berat|berapa)\b.*)?$/i.exec(full.replace(/(\d+(?:[.,]\d+)?)\s*kg\b/gi, '').replace(/\s+/g, ' ').trim())?.[1]?.replace(/[,\s]+$/, '');
        // produk yang sudah dibahas di riwayat (model sungguhan mengambilnya dari konteks)
        const prod = /Produk Uji/i.test(u) ? [{ nama: 'Produk Uji', jumlah: Number(/(\d+)\s*unit/i.exec(full)?.[1] ?? 1) }] : undefined;
        text = call('cek_ongkir', { ...(dest ? { tujuan: dest } : {}), ...(kg ? { berat_kg: Number(kg.replace(',', '.')) } : prod ? { produk: prod } : {}) });
      }
      else if ((m = /pesan (\d+) ([^,]+?)(?:,? tujuan_id=(\d+) kurir=(\w+) layanan=(\w+))?$/i.exec(q))) text = call('buat_pesanan', { items: [{ produk: m[2]!.trim(), jumlah: Number(m[1]) }], ...(m[3] ? { tujuan_id: Number(m[3]), kurir: m[4], layanan: m[5] } : {}) });
      else if (/kirim qris/i.test(q)) text = call('kirim_qris', {});
      else if ((m = /panggil alat (\w+)/i.exec(q))) text = call(m[1]!, {});
      else text = JSON.stringify({ reply: `Baik kak, untuk "${q}" kami bantu ya.`, handover: false, reason: null, actions: [] });
    }
    else if (req.json && /"(contact_fields|summary_points|variations|task_drafts|day_plan|task_steps|meeting_brief|time_windows)"/.test(lastUser(req))) {
      text = JSON.stringify(smartCrm(lastUser(req)));
    } else if (mode === 'echo' && req.json && /\{"s":\[\{"v"/.test(`${req.system}\n${lastUser(req)}`)) {
      // Uji struktur prompt (ADR-0035) tanpa membocorkan isi: hanya hitungan bagian-bagian prompt
      const ctx = req.context ?? '';
      const info = `hist=${(lastUser(req).match(/^(Pelanggan|Staf|Asisten)/gm) ?? []).length} kb=${(ctx.match(/^\[\d+\] /gm) ?? []).length} prod=${(ctx.match(/^- nama=/gm) ?? []).length} summary=${/## RINGKASAN/.test(ctx)} style=${/Gaya penulisan staf/.test(ctx)} ex=${(ctx.match(/^• /gm) ?? []).length} cache=${req.cachePrefix !== false}`;
      text = JSON.stringify({ s: ['i', 'f', 'c'].map((v) => ({ v, t: info })) });
    } else if (req.json && /\{"s":\[\{"v"/.test(`${req.system}\n${lastUser(req)}`)) {
      // Co-Pilot format ringkas (ADR-0035). Model ID "mock:long" → opsi melebihi batas kata (uji validasi), "mock:badjson" → teks polos
      const long = src.modelId === 'mock:long';
      const filler = long ? ' ' + Array.from({ length: 60 }, (_, i) => `kata${i}`).join(' ') : '';
      text = src.modelId === 'mock:badjson'
        ? 'Terima kasih atas pertanyaannya kak, kami bantu cek ya'
        : JSON.stringify({ s: [{ v: 'i', t: `Terkait "${q}", berikut informasinya.${filler}` }, { v: 'f', t: `Halo kak 😊 soal "${q}", siap kami bantu!` }, { v: 'c', t: 'Mau kami proseskan sekarang, kak?' }] });
    } else if (req.json && /"rolling_summary"/.test(lastUser(req))) {
      text = JSON.stringify({ rolling_summary: 'Pelanggan menanyakan produk; menunggu informasi harga; belum ada kesepakatan.' });
    } else if (req.json && /"suggestions"/.test(lastUser(req))) {
      text = JSON.stringify({
        suggestions: [
          { variant: 'informative', text: `Terima kasih sudah bertanya. Terkait "${q}", berikut informasinya: …` },
          { variant: 'friendly', text: `Halo kak 😊 soal "${q}", siap kami bantu ya!` },
          { variant: 'closing', text: `Bisa langsung kami proseskan pesanannya sekarang, kak? 🙏` },
        ],
      });
    } else if (req.json && /"facts"/.test(lastUser(req))) {
      // Ekstraksi pasif (ADR-0021) — heuristik deterministik untuk uji
      const all = lastUser(req);
      const facts: unknown[] = [];
      const followups: unknown[] = [];
      const anak = /anak saya(?: bernama| namanya)? ?([A-Z][a-z]+)?[^.\n]*ulang tahun/i.exec(all);
      if (anak) facts.push({ type: 'relationship', relation: 'anak', name: anak[1] ?? 'Anak', label: `Ulang tahun anak${anak[1] ? ` (${anak[1]})` : ''}`, date: /tanggal (\d{4}-\d{2}-\d{2})/.exec(all)?.[1] ?? null, evidence: anak[0].slice(0, 120) });
      if (/hadiah untuk ibu/i.test(all)) facts.push({ type: 'relationship', relation: 'orang_tua', name: 'Ibu', label: 'Membeli hadiah untuk ibu', date: null, evidence: 'hadiah untuk ibu' });
      const fu = /kabari (?:saya )?(?:lagi )?(?:hari )?(senin|selasa|rabu|kamis|jumat|sabtu|minggu)/i.exec(all);
      if (fu) followups.push({ title: `Kabari pelanggan hari ${fu[1]}`, due_date: /due (\d{4}-\d{2}-\d{2})/.exec(all)?.[1] ?? null, evidence: fu[0] });
      text = JSON.stringify({ facts, followups });
    } else if (req.json && /"intent"/.test(lastUser(req))) {
      const intent = /grosir|reseller|partai|b2b/i.test(q) ? 'grosir_b2b' : /rusak|error|tidak bisa|komplain|kecewa/i.test(q) ? 'komplain_teknis' : /transfer|bukti bayar|sudah bayar/i.test(q) ? 'konfirmasi_bayar' : /harga|stok|ready|produk/i.test(q) ? 'produk' : 'lainnya';
      text = JSON.stringify({ intent, sentiment: /kecewa|marah|parah|lambat/i.test(q) ? 'negatif' : 'netral', confidence: 0.8 });
    } else if (req.json && /"need"/.test(lastUser(req))) {
      text = JSON.stringify({ need: `Pelanggan bertanya: ${q.slice(0, 80)}`, status: 'Belum ada kesepakatan', sentiment: /kecewa|marah/i.test(lastUser(req)) ? 'negatif' : 'netral' });
    } else if (req.json && /"message"/.test(lastUser(req))) {
      const nama = /Nama pelanggan: ([^\n]+)/.exec(lastUser(req))?.[1] ?? 'Kak';
      text = JSON.stringify({ message: `Halo ${nama} 😊 ${/ulang tahun/i.test(lastUser(req)) ? 'selamat ulang tahun untuk si kecil! Semoga sehat selalu 🎂' : 'semoga kabarnya baik. Kami ingin menyapa kembali 🙏'}` });
    } else if (req.json && /"actions"/.test(lastUser(req))) {
      const order = /pesan|order|beli/i.test(q);
      text = JSON.stringify({
        reply: order ? 'Siap kak, kami bantu catat pesanannya ya.' : `Terima kasih kak, untuk "${q}" kami bantu jelaskan ya.`,
        handover: false,
        reason: null,
        actions: order ? [{ type: 'add_tag', name: 'calon-pembeli' }, { type: 'set_lead_status', name: 'Hot' }] : [],
      });
    } else if (req.json) {
      text = JSON.stringify({ reply: `Jawaban simulasi untuk: ${q}`, handover: /komplain|marah|kecewa|admin|manusia/i.test(q), reason: null });
    } else text = `Jawaban mock untuk: ${q}`;
    const inputTokens = Math.ceil((req.system.length + req.messages.reduce((n, m) => n + m.content.length, 0)) / 4);
    return { text, inputTokens, outputTokens: Math.ceil(text.length / 4), modelServed: src.modelId, latencyMs: Date.now() - started, host: 'mock' };
  },

  async embed(input) {
    return { vectors: input.map((t) => mockEmbedding(t)), inputTokens: input.reduce((n, t) => n + Math.ceil(t.length / 4), 0) };
  },

  async listModels() {
    return ['mock', 'mock:slow', 'mock:timeout', 'mock:429', 'mock:500', 'mock:401', 'mock:quota', 'mock:invalid', 'mock:refuse', 'mock:long', 'mock:badjson', 'mock:echo'];
  },
};
