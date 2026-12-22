import { inArray, sql } from 'drizzle-orm';
import { agentStyleExamples, agentStyleProfiles } from '@omni/db';
import { ai } from '../context.ts';
import { embed, hasVector, vecLiteral } from '../knowledge.ts';
import { withUserScope } from '../style.ts';
import { loadEfficiency } from './config.ts';
import { diceSimilarity, normalizeQuestion } from './text.ts';

const styleVecTable = (kbTable: string) => `style_${kbTable.replace(/^kb_vec_/, 'vec_')}`;

/** Vektor contoh gaya (pgvector, tabel dinamis per model/dimensi). Hanya teks tersamar; akses selalu difilter user_id. */
export async function indexExampleVectors(userId: string, workspaceId: string, rows: { id: string; text: string }[]) {
  if (!rows.length || !(await hasVector())) return;
  const { db } = ai();
  const e = await embed(workspaceId, rows.map((r) => r.text));
  if (!e) return;
  const table = styleVecTable(e.table);
  await db.execute(sql.raw(`create table if not exists ${table} (example_id uuid primary key references agent_style_examples(id) on delete cascade, user_id uuid not null, workspace_id uuid not null, embedding vector(${e.vectors[0]!.length}) not null)`));
  await db.execute(sql.raw(`create index if not exists ${table}_user_idx on ${table} (user_id)`));
  for (const [i, r] of rows.entries()) {
    await db.execute(sql`insert into ${sql.raw(table)} (example_id, user_id, workspace_id, embedding) values (${r.id}, ${userId}, ${workspaceId}, ${vecLiteral(e.vectors[i]!)}::vector) on conflict (example_id) do update set embedding = excluded.embedding`);
  }
}

/** TOP-N contoh balasan staf paling relevan dengan pertanyaan saat ini (pgvector; fallback kemiripan kata). Isolasi per user (RLS). */
export async function topStyleExamples(userId: string, workspaceId: string, query: string, n: number): Promise<string[]> {
  if (n <= 0 || !query.trim()) return [];
  const { db, log } = ai();
  try {
    if (await hasVector()) {
      const e = await embed(workspaceId, [query]);
      if (e) {
        const table = styleVecTable(e.table);
        const ids = await db.execute<{ example_id: string }>(sql`select example_id from ${sql.raw(table)} where user_id = ${userId} order by embedding <=> ${vecLiteral(e.vectors[0]!)}::vector asc limit ${n}`);
        if (ids.length) {
          // Teks dibaca lewat scope RLS milik user itu sendiri (ADR-0013)
          const rows = await withUserScope(userId, (tx) => tx.select({ id: agentStyleExamples.id, text: agentStyleExamples.text }).from(agentStyleExamples).where(inArray(agentStyleExamples.id, ids.map((x) => x.example_id))));
          const order = new Map(ids.map((x, i) => [x.example_id, i]));
          return rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((r) => r.text).slice(0, n);
        }
      }
    }
  } catch (err) {
    log.info({ err: (err as Error).message }, 'pencarian vektor contoh gaya gagal — memakai kemiripan kata');
  }
  const all = await withUserScope(userId, (tx) => tx.select({ text: agentStyleExamples.text }).from(agentStyleExamples));
  const q = normalizeQuestion(query);
  return all
    .map((x) => ({ t: x.text, s: diceSimilarity(q, x.text) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => x.t);
}

/**
 * Hitung pesan terkirim staf; tiap N pesan (default 25) `recompute` dipanggil untuk memperbarui `ai_style_summary`.
 * Mengembalikan 'refreshed' bila ambang tercapai.
 */
export async function noteStaffMessageSent(userId: string, workspaceId: string, recompute: (userId: string) => Promise<unknown>) {
  const cfg = await loadEfficiency(workspaceId);
  if (!cfg.features.styleCompression) return 'off' as const;
  const [row] = await withUserScope(userId, (tx) =>
    tx
      .insert(agentStyleProfiles)
      .values({ userId, workspaceId, sentSinceSummary: 1 })
      .onConflictDoUpdate({ target: agentStyleProfiles.userId, set: { sentSinceSummary: sql`${agentStyleProfiles.sentSinceSummary} + 1` } })
      .returning({ n: agentStyleProfiles.sentSinceSummary }),
  );
  if ((row?.n ?? 0) >= cfg.styleSummaryEvery) {
    await recompute(userId);
    return 'refreshed' as const;
  }
  return 'counted' as const;
}
