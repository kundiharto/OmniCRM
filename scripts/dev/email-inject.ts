import { simpleParser } from 'mailparser';
import { Queue } from 'bullmq';
import { mailToDraft, stripQuoted } from '@omni/channels';
import { createRedis } from '@omni/server';
const channelId = process.argv[2];
const raw = [
  'From: "Rina Pelanggan" <Rina@Contoh.co.id>',
  'To: cs@toko.test',
  'Subject: Re: Tanya garansi produk',
  'Message-ID: <abc123@contoh.co.id>',
  'In-Reply-To: <lama@toko.test>',
  'References: <awal@toko.test> <lama@toko.test>',
  'Date: ' + new Date().toUTCString(),
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="B"',
  '',
  '--B',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Halo, garansinya berapa lama ya?',
  '',
  'On Mon, 1 Dec 2026 at 10:00, CS Toko <cs@toko.test> wrote:',
  '> Terima kasih sudah menghubungi kami',
  '--B',
  'Content-Type: application/pdf; name="nota.pdf"',
  'Content-Disposition: attachment; filename="nota.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('%PDF-1.4 uji').toString('base64'),
  '--B--',
].join('\r\n');
const mail = await simpleParser(raw);
const draft = mailToDraft(mail, { fromAddress: 'cs@toko.test' });
console.log('stripQuoted ok:', stripQuoted('Halo\n\nPada Sen, 1 Des 2026 CS menulis:\n> lama') === 'Halo');
const auto = mailToDraft(await simpleParser('From: bot@x.test\r\nAuto-Submitted: auto-replied\r\nSubject: OOO\r\n\r\nSaya cuti'), { fromAddress: 'cs@toko.test' });
console.log('auto-reply diabaikan:', auto === null);
console.log('draft:', JSON.stringify({ id: draft!.externalId, from: draft!.email, text: draft!.text, meta: draft!.conversationMeta, media: draft!.media?.map((m) => m.name + ' ' + m.mime + ' ' + m.data?.length) }));
const { media, ...rest } = draft!;
const att = [];
const q = new Queue('channel-events', { connection: createRedis({ forBullmq: true }) });
await q.add('message.inbound', { type: 'message.inbound', payload: { ...rest, attachments: att, channelId } });
await q.close();
process.exit(0);
