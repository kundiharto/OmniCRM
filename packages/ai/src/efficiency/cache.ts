import { createHash } from 'node:crypto';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { aiAssistantProfiles, aiSemanticCache } from '@omni/db';
import { ai } from '../context.ts';
import { embed, hasVector, vecLiteral } from '../knowledge.ts';
import { diceSimilarity, normalizeQuestion, type Suggestion } from './text.ts';

/**
 * Semantic Cache FAQ (ADR-0035). Aturan keamanan:
 *  - SELALU dibatasi `workspace_id` (tidak pernah lintas workspace);
 *  - jawaban disimpan netral (nama kontak → {{nama}}) dan tidak ditulis bila memuat data kontak;
 *  - entri dikunci pada "cap pengetahuan" (KB + katalog + profil asisten); cap berubah → entri tidak pernah dipakai & dibuang;
 *  - mutasi KB juga menghapus seluruh cache workspace secara langsung (indexDocument).
 */
const LEXICAL_SCAN = 200;

/** Cap versi pengetahuan workspace: berubah bila dokumen KB, produk (harga/stok), atau profil asisten berubah. */
export async function knowledgeStamp(workspaceId: string): Promise<string> {
  const { db } = ai();
  const [kb] = await db.execute<{ n: string; u: string | null; p: string | null }>(sql`select count(*)::text as n, max(updated_at)::text as u, max(published_at)::text as p from kb_documents where workspace_id = ${workspaceId} and status in ('published','archived')`);
  const [pr] = await db.execute<{ n: string; u: string | null; s: string | null }>(sql`select count(*)::text as n, max(updated_at)::text as u, (coalesce(sum(price),0) + coalesce(sum(stock),0))::text as s from products where workspace_id = ${workspaceId} and active = true`);
  const [prof] = await db.select({ v: sql<number>`coalesce(max(${aiAssistantProfiles.version}),0)::int` }).from(aiAssistantProfiles).where(and(eq(aiAssistantProfiles.workspaceId, workspaceId), eq(aiAssistantProfiles.status, 'published')));
  return createHash('sha1').update(JSON.stringify([kb, pr, prof?.v ?? 0])).digest('hex').slice(0, 16);
}

async function embedQuestion(workspaceId: string, text: string): Promise<{ table: string; vector: number[] } | null> {
  try {
    if (!(await hasVector())) return null;
    const e = await embed(workspaceId, [text]);
    if (!e) return null;
    // `embed` sudah membuat tabel kb_vec_*; nama tabel cache diturunkan dari tabel itu agar dimensi/model selaras
    const table = `semcache_${e.table.replace(/^kb_vec_/, 'vec_')}`;
    await ai().db.execute(
      sql.raw(`create table if not exists ${table} (
        cache_id uuid primary key references ai_semantic_cache(id) on delete cascade,
        workspace_id uuid not null,
        embedding vector(${e.vectors[0]!.length}) not null)`),
    );
    return { table, vector: e.vectors[0]! };
  } catch (err) {
    ai().log.warn({ err: (err as Error).message }, 'embedding semantic cache gagal — memakai kecocokan leksikal');
    return null;
  }
}

export interface CacheHit {
  id: string;
  similarity: number;
  mode: 'vector' | 'lexical';
  suggestions: Suggestion[];
  knowledgeRefs: { type: string; id: string; title: string }[];
}
export interface CacheLookup {
  hit: CacheHit | null;
  stamp: string;
  emb: { table: string; vector: number[] } | null;
}

export async function lookupSemanticCache(workspaceId: string, question: string, threshold: number): Promise<CacheLookup> {
  const { db } = ai();
  const stamp = await knowledgeStamp(workspaceId);
  const emb = await embedQuestion(workspaceId, question);
  let hit: CacheHit | null = null;
  if (emb) {
    const rows = await db.execute<{ id: string; suggestions: Suggestion[]; knowledge_refs: CacheHit['knowledgeRefs']; d: number }>(sql`
      select c.id, c.suggestions, c.knowledge_refs, v.embedding <=> ${vecLiteral(emb.vector)}::vector as d
      from ${sql.raw(emb.table)} v join ai_semantic_cache c on c.id = v.cache_id
      where v.workspace_id = ${workspaceId} and c.workspace_id = ${workspaceId} and c.stamp = ${stamp}
      order by d asc limit 1`);
    const r = rows[0];
    if (r && 1 - Number(r.d) >= threshold) hit = { id: r.id, similarity: 1 - Number(r.d), mode: 'vector', suggestions: r.suggestions, knowledgeRefs: r.knowledge_refs };
  }
  if (!hit) {
    const rows = await db
      .select()
      .from(aiSemanticCache)
      .where(and(eq(aiSemanticCache.workspaceId, workspaceId), eq(aiSemanticCache.stamp, stamp)))
      .orderBy(desc(sql`coalesce(${aiSemanticCache.lastHitAt}, ${aiSemanticCache.createdAt})`))
      .limit(LEXICAL_SCAN);
    const q = normalizeQuestion(question);
    let best: { row: (typeof rows)[number]; s: number } | null = null;
    for (const row of rows) {
      const s = diceSimilarity(q, row.questionNorm);
      if (!best || s > best.s) best = { row, s };
    }
    if (best && best.s >= threshold) hit = { id: best.row.id, similarity: best.s, mode: 'lexical', suggestions: best.row.suggestions, knowledgeRefs: best.row.knowledgeRefs };
  }
  if (hit) await db.update(aiSemanticCache).set({ hits: sql`${aiSemanticCache.hits} + 1`, lastHitAt: new Date() }).where(eq(aiSemanticCache.id, hit.id));
  return { hit, stamp, emb };
}

export async function storeSemanticCache(workspaceId: string, question: string, suggestions: Suggestion[], knowledgeRefs: CacheHit['knowledgeRefs'], lookup: Pick<CacheLookup, 'stamp' | 'emb'>, maxEntries = 500) {
  const { db } = ai();
  // Cap sudah berubah selama pembuatan jawaban → jangan simpan (jawaban mungkin berdasar pengetahuan lama)
  if ((await knowledgeStamp(workspaceId)) !== lookup.stamp) return null;
  await db.delete(aiSemanticCache).where(and(eq(aiSemanticCache.workspaceId, workspaceId), ne(aiSemanticCache.stamp, lookup.stamp)));
  const [row] = await db.insert(aiSemanticCache).values({ workspaceId, questionNorm: normalizeQuestion(question), stamp: lookup.stamp, suggestions, knowledgeRefs }).returning({ id: aiSemanticCache.id });
  if (lookup.emb) {
    await db.execute(sql`insert into ${sql.raw(lookup.emb.table)} (cache_id, workspace_id, embedding) values (${row!.id}, ${workspaceId}, ${vecLiteral(lookup.emb.vector)}::vector) on conflict (cache_id) do nothing`);
  }
  // Batasi ukuran: buang entri paling lama bila melebihi maxEntries
  await db.execute(sql`delete from ai_semantic_cache where workspace_id = ${workspaceId} and id in (select id from ai_semantic_cache where workspace_id = ${workspaceId} order by coalesce(last_hit_at, created_at) desc offset ${maxEntries})`);
  return row!.id;
}

export async function invalidateSemanticCache(workspaceId: string) {
  await ai().db.delete(aiSemanticCache).where(eq(aiSemanticCache.workspaceId, workspaceId));
}
