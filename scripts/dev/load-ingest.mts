/**
 * Uji beban jalur pesan masuk (Fase 10): event → antrian channel-events → ingest → otomasi.
 * Hanya memakai channel SIMULATOR (tidak mengirim apa pun ke WhatsApp).
 * Pakai: npx tsx --env-file=.env scripts/dev/load-ingest.mts <simulatorChannelId> [jumlahPesan=300] [jumlahKontak=100]
 * Data uji (nomor 62899900xxxxx) dihapus otomatis di akhir.
 */
import { Queue } from 'bullmq';
import postgres from 'postgres';
import { createRedis } from '../../packages/server/src/index.ts';
import { QUEUES, type ChannelEvent } from '../../packages/shared/src/index.ts';

const [channelId, nArg, cArg] = process.argv.slice(2);
if (!channelId) throw new Error('channelId simulator wajib');
const N = Number(nArg ?? 300);
const C = Number(cArg ?? 100);
const sql = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => undefined });
const [ch] = await sql`select type from channels where id = ${channelId}`;
if (ch?.type !== 'simulator') throw new Error('Hanya untuk channel simulator');

const q = new Queue<ChannelEvent>(QUEUES.channelEvents, { connection: createRedis({ forBullmq: true }) });
const phone = (i: number) => `62899900${String(i % C).padStart(5, '0')}`;
const before = Number((await sql`select count(*)::int n from messages where channel_id = ${channelId}`)[0]!.n);
const t0 = Date.now();
await q.addBulk(
  Array.from({ length: N }, (_, i) => ({
    name: 'message.inbound',
    data: { type: 'message.inbound', payload: { channelId, externalId: `load-${t0}-${i}`, identifier: phone(i), replyAddress: phone(i), phone: phone(i), displayName: `Beban ${i % C}`, fromMe: false, text: `Pesan uji beban #${i}`, timestamp: Date.now() } },
  })),
);
const enq = Date.now() - t0;
let done = 0;
while (Date.now() - t0 < 120_000) {
  done = Number((await sql`select count(*)::int n from messages where channel_id = ${channelId}`)[0]!.n) - before;
  if (done >= N) break;
  await new Promise((r) => setTimeout(r, 250));
}
const total = (Date.now() - t0) / 1000;
console.log(`Antre ${N} event: ${enq} ms · tersimpan ${done}/${N} dalam ${total.toFixed(1)} dtk → ${(done / total).toFixed(0)} pesan/dtk`);

// Tunggu otomasi selesai, lalu bersihkan data uji
await new Promise((r) => setTimeout(r, 3000));
const del = await sql`delete from contacts where phone like '62899900%' returning id`;
console.log(`Data uji dihapus: ${del.length} kontak (beserta percakapan & pesan).`);
await q.close();
await sql.end();
process.exit(done >= N ? 0 : 1);
