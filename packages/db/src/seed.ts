import { hashPassword } from '@omni/server';
import { createDb } from './index.ts';
import { cannedResponses, channelMembers, channels, pipelineStages, pipelines, users, workspaces } from './schema.ts';

const email = process.env.SEED_ADMIN_EMAIL;
const password = process.env.SEED_ADMIN_PASSWORD;
if (!email || !password) throw new Error('Set SEED_ADMIN_EMAIL dan SEED_ADMIN_PASSWORD di .env');

const { db, client } = createDb();

const existing = await db.select().from(workspaces).limit(1);
if (existing.length) {
  console.log('Seed dilewati: workspace sudah ada');
  await client.end();
  process.exit(0);
}

const [ws] = await db.insert(workspaces).values({ name: process.env.SEED_WORKSPACE_NAME ?? 'Perusahaan Saya' }).returning();
const [admin] = await db
  .insert(users)
  .values({
    workspaceId: ws!.id,
    name: 'Admin',
    email,
    role: 'admin',
    availability: 'online',
    passwordHash: await hashPassword(password),
  })
  .returning();

const [pl] = await db.insert(pipelines).values({ workspaceId: ws!.id, name: 'Penjualan', position: 0, isDefault: true }).returning();
await db.insert(pipelineStages).values([
  { workspaceId: ws!.id, pipelineId: pl!.id, name: 'New Lead', position: 1, kind: 'open', color: '#3b82f6' },
  { workspaceId: ws!.id, pipelineId: pl!.id, name: 'Qualified', position: 2, kind: 'open', color: '#8b5cf6' },
  { workspaceId: ws!.id, pipelineId: pl!.id, name: 'Proposal', position: 3, kind: 'open', color: '#f59e0b' },
  { workspaceId: ws!.id, pipelineId: pl!.id, name: 'Won', position: 4, kind: 'won', color: '#10b981' },
  { workspaceId: ws!.id, pipelineId: pl!.id, name: 'Lost', position: 5, kind: 'lost', color: '#ef4444' },
]);

const [sim] = await db
  .insert(channels)
  .values({
    workspaceId: ws!.id,
    type: 'simulator',
    name: 'Simulator',
    connStatus: 'connected',
    settings: { autoAssign: true },
  })
  .returning();
await db.insert(channelMembers).values({ channelId: sim!.id, userId: admin!.id });

await db.insert(cannedResponses).values([
  {
    workspaceId: ws!.id,
    shortcode: 'salam',
    body: 'Halo kak, terima kasih sudah menghubungi kami 🙏 Ada yang bisa kami bantu?',
  },
  {
    workspaceId: ws!.id,
    shortcode: 'tutup',
    body: 'Terima kasih kak, kalau ada pertanyaan lain jangan ragu chat kami lagi ya 😊',
  },
]);

console.log(`Seed selesai. Login dengan ${email} (password ada di .env)`);
await client.end();
