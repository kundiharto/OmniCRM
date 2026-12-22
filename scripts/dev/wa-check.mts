import { Queue, QueueEvents } from 'bullmq';
import { createRedis } from '@omni/server';
const q = new Queue('wa-rpc', { connection: createRedis({ forBullmq: true }) });
const ev = new QueueEvents('wa-rpc', { connection: createRedis({ forBullmq: true }) });
const job = await q.add('check', { type: 'check', channelId: process.argv[2], phone: process.argv[3] ?? '6281000000000' });
try { console.log(JSON.stringify(await job.waitUntilFinished(ev, 15000))); } catch (e) { console.log('ERR ' + (e as Error).message); }
process.exit(0);
