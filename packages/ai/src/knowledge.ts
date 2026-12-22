import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { aiSemanticCache, aiSources, kbChunks, kbDocuments, products } from '@omni/db';
import { ai } from './context.ts';
import { egressPolicyOf, loadPolicy } from './policy.ts';
import { getLlmAdapter, resolveSource } from './router.ts';
import { STOP, searchTerms } from './text.ts';

/**
 * Knowledge base global (ADR-0012):
 *  - pencarian leksikal (full-text "simple" + prefix) SELALU tersedia, tanpa ketergantungan;
 *  - pencarian vektor AKTIF bila ekstensi pgvector ada DAN workspace punya sumber dengan tujuan "embed".
 *    Vektor disimpan per model di tabel dinamis kb_vec_<hash> (dimensi berbeda tidak dicampur).
 */


export function tokens(q: string) {
  return searchTerms(q, STOP);
}

/** Pecah dokumen menjadi potongan ±900 karakter mengikuti paragraf/kalimat. */
export function chunkText(text: string, max = 900): string[] {
  const paras = text.replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = '';
  };
  for (const p of paras) {
    if (p.length > max) {
      push();
      let buf = '';
      for (const s of p.split(/(?<=[.!?])\s+/)) {
        if ((buf + ' ' + s).length > max) {
          if (buf) out.push(buf.trim());
          buf = s;
        } else buf += ' ' + s;
      }
      if (buf.trim()) out.push(buf.trim());
      continue;
    }
    if ((cur + '\n\n' + p).length > max) push();
    cur += (cur ? '\n\n' : '') + p;
  }
  push();
  return out;
}

// ── pgvector & embedding ─────────────────────────────────────────────────────
let vectorAvailable: boolean | undefined;
export async function hasVector(): Promise<boolean> {
  if (vectorAvailable !== undefined) return vectorAvailable;
  const { db, log } = ai();
  try {
    await db.execute(sql`create extension if not exists vector`);
    vectorAvailable = true;
  } catch (err) {
    log.info({ err: (err as Error).message }, 'pgvector tidak tersedia — knowledge base memakai pencarian leksikal');
    vectorAvailable = false;
  }
  return vectorAvailable;
}

async function embedSource(workspaceId: string) {
  const { db } = ai();
  const rows = await db.select().from(aiSources).where(and(eq(aiSources.workspaceId, workspaceId), sql`${aiSources.ownerUserId} is null`));
  const src = rows
    .map(resolveSource)
    .filter((s) => s.enabled && !s.disabledByAdmin && s.purposes.includes('embed') && getLlmAdapter(s.adapterKind)?.embed)
    .sort((a, b) => a.priority - b.priority)[0];
  return src;
}

const vecTable = (modelKey: string, dims: number) => `kb_vec_${createHash('sha1').update(`${modelKey}|${dims}`).digest('hex').slice(0, 12)}`;

export async function embed(workspaceId: string, texts: string[]) {
  if (!texts.length || !(await hasVector())) return null;
  const src = await embedSource(workspaceId);
  if (!src) return null;
  const policy = await loadPolicy(workspaceId);
  const adapter = getLlmAdapter(src.adapterKind)!;
  const { vectors } = await adapter.embed!(texts, src, { egress: egressPolicyOf(policy), timeoutMs: Math.min(src.timeoutMs, 60_000), audit: () => undefined });
  const dims = vectors[0]?.length ?? 0;
  if (!dims) return null;
  const table = vecTable(`${src.adapterKind}:${src.baseUrl}:${src.modelId}`, dims);
  await ai().db.execute(
    sql.raw(`create table if not exists ${table} (
      chunk_id uuid primary key references kb_chunks(id) on delete cascade,
      workspace_id uuid not null,
      variant text not null,
      embedding vector(${dims}) not null)`),
  );
  return { table, vectors };
}

export const vecLiteral = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : '0')).join(',')}]`;

/** Bangun ulang potongan (dan vektornya bila tersedia) untuk satu varian dokumen. */
export async function indexDocument(documentId: string) {
  const { db, log } = ai();
  const [doc] = await db.select().from(kbDocuments).where(eq(kbDocuments.id, documentId));
  if (!doc) return;
  // Pengetahuan berubah → jawaban FAQ tersimpan tidak boleh dipakai lagi (ADR-0035)
  await db.delete(aiSemanticCache).where(eq(aiSemanticCache.workspaceId, doc.workspaceId));
  const variants: { variant: 'published' | 'draft'; text: string | null }[] = [
    { variant: 'published', text: doc.status === 'archived' ? null : doc.publishedBody },
    { variant: 'draft', text: doc.status === 'draft' || doc.status === 'in_review' ? doc.body : null },
  ];
  for (const { variant, text } of variants) {
    await db.delete(kbChunks).where(and(eq(kbChunks.documentId, doc.id), eq(kbChunks.variant, variant)));
    if (!text?.trim()) continue;
    const pieces = chunkText(text);
    const rows = await db
      .insert(kbChunks)
      .values(pieces.map((content, seq) => ({ workspaceId: doc.workspaceId, documentId: doc.id, variant, seq, title: doc.title, content })))
      .returning({ id: kbChunks.id, content: kbChunks.content });
    try {
      const emb = await embed(doc.workspaceId, rows.map((r) => `${doc.title}\n${r.content}`));
      if (emb) {
        for (const [i, r] of rows.entries()) {
          await db.execute(
            sql`insert into ${sql.raw(emb.table)} (chunk_id, workspace_id, variant, embedding) values (${r.id}, ${doc.workspaceId}, ${variant}, ${vecLiteral(emb.vectors[i]!)}::vector) on conflict (chunk_id) do update set embedding = excluded.embedding`,
          );
        }
      }
    } catch (err) {
      log.warn({ err: (err as Error).message, documentId }, 'embedding gagal — dokumen tetap dapat dicari secara leksikal');
    }
  }
}

export interface KnowledgeHit {
  chunkId: string;
  documentId: string;
  title: string;
  content: string;
  score: number;
}

/** Retrieval hibrida: leksikal + (opsional) vektor, digabung dengan Reciprocal Rank Fusion. */
export async function retrieve(workspaceId: string, query: string, variants: ('published' | 'draft')[] = ['published'], limit = 5, docIds?: string[]): Promise<KnowledgeHit[]> {
  const { db, log } = ai();
  limit = Math.min(10, Math.max(1, Math.floor(limit))); // Micro-RAG (ADR-0035): batas keras jumlah potongan
  const toks = tokens(query);
  const lexical: KnowledgeHit[] = [];
  if (toks.length) {
    const tsq = toks.map((t) => `${t.replace(/[^\p{L}\p{N}]/gu, '')}:*`).join(' | ');
    const rows = await db.execute<{ id: string; document_id: string; title: string; content: string; r: number }>(sql`
      select id, document_id, title, content,
             ts_rank_cd(to_tsvector('simple', title || ' ' || content), to_tsquery('simple', ${tsq})) as r
      from kb_chunks
      where workspace_id = ${workspaceId} and variant in ${variants}${docIds?.length ? sql` and document_id in ${docIds}` : sql``}
        and to_tsvector('simple', title || ' ' || content) @@ to_tsquery('simple', ${tsq})
      order by r desc limit ${limit * 2}`);
    for (const r of rows) lexical.push({ chunkId: r.id, documentId: r.document_id, title: r.title, content: r.content, score: Number(r.r) });
  }
  let vector: KnowledgeHit[] = [];
  try {
    const emb = query.trim() ? await embed(workspaceId, [query]) : null;
    if (emb) {
      const rows = await db.execute<{ id: string; document_id: string; title: string; content: string; d: number }>(sql`
        select c.id, c.document_id, c.title, c.content, v.embedding <=> ${vecLiteral(emb.vectors[0]!)}::vector as d
        from ${sql.raw(emb.table)} v join kb_chunks c on c.id = v.chunk_id
        where v.workspace_id = ${workspaceId} and v.variant in ${variants}${docIds?.length ? sql` and c.document_id in ${docIds}` : sql``}
        order by d asc limit ${limit * 2}`);
      vector = rows.map((r) => ({ chunkId: r.id, documentId: r.document_id, title: r.title, content: r.content, score: 1 - Number(r.d) }));
    }
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'pencarian vektor gagal — memakai hasil leksikal');
  }
  const fused = new Map<string, KnowledgeHit & { rrf: number }>();
  for (const list of [lexical, vector]) {
    list.forEach((h, rank) => {
      const cur = fused.get(h.chunkId) ?? { ...h, rrf: 0 };
      cur.rrf += 1 / (60 + rank);
      fused.set(h.chunkId, cur);
    });
  }
  return [...fused.values()].sort((a, b) => b.rrf - a.rrf).slice(0, limit);
}

export interface ProductHit {
  id: string;
  name: string;
  price: number;
  currency: string;
  stock: number | null;
  description: string | null;
  attributes: Record<string, string>;
  category?: string | null;
  brand?: string | null;
  unit?: string | null;
}

/**
 * Produk relevan dari katalog terstruktur — sumber tunggal harga & stok (phase-5-ai.md §4).
 * Mencari di `search_text` (nama, SKU, kategori, merek, kata kunci, deskripsi, nama-tanpa-tanda-baca) lewat indeks trigram,
 * diurutkan menurut bobot: nama/SKU 3, kategori/merek/kata kunci 2, deskripsi 1. Tanpa hasil → cadangan toleran salah ketik (kemiripan trigram).
 */
export async function searchProducts(workspaceId: string, query: string, limit = 5): Promise<ProductHit[]> {
  const toks = tokens(query);
  if (!toks.length) return [];
  const like = (t: string) => '%' + t.replace(/[\\%_]/g, '\\$&') + '%';
  const score = sql.join(
    toks.map((t) => sql`(case when ${products.name} ilike ${like(t)} or coalesce(${products.sku},'') ilike ${like(t)} then 3 else 0 end + case when coalesce(${products.category},'') ilike ${like(t)} or coalesce(${products.brand},'') ilike ${like(t)} or coalesce(${products.keywords},'') ilike ${like(t)} then 2 else 0 end + case when ${products.searchText} ilike ${like(t)} then 1 else 0 end)`),
    sql` + `,
  );
  // Gabungan token tanpa tanda baca ("mc 7825g" → "mc7825g") agar penulisan berbeda tetap cocok dengan nama/SKU
  const squashed = query.toLowerCase().replace(/[^a-z0-9]/g, '');
  const squashedMatch = squashed.length >= 4 && squashed.length <= 30 ? sql` or ${products.searchText} like ${'%' + squashed + '%'}` : sql``;
  const cols = {
    id: products.id, name: products.name, price: products.price, currency: products.currency, stock: products.stock,
    description: products.description, attributes: products.attributes, category: products.category, brand: products.brand, unit: products.unit,
  };
  const d = ai().db;
  let rows = await d
    .select(cols)
    .from(products)
    .where(and(eq(products.workspaceId, workspaceId), eq(products.active, true), sql`(${sql.join(toks.map((t) => sql`${products.searchText} ilike ${like(t)}`), sql` or `)}${squashedMatch})`))
    .orderBy(sql`(${score}) desc`, products.name)
    .limit(limit);
  if (!rows.length) {
    // Cadangan: salah ketik ("moisure meter") — kemiripan trigram nama/kata kunci
    rows = await d
      .select(cols)
      .from(products)
      .where(and(eq(products.workspaceId, workspaceId), eq(products.active, true), sql`greatest(similarity(${products.name}, ${query}), similarity(coalesce(${products.keywords},''), ${query})) > 0.3`))
      .orderBy(sql`greatest(similarity(${products.name}, ${query}), similarity(coalesce(${products.keywords},''), ${query})) desc`)
      .limit(limit);
  }
  return rows;
}

export async function documentsByIds(ids: string[]) {
  if (!ids.length) return [];
  return ai().db.select({ id: kbDocuments.id, title: kbDocuments.title }).from(kbDocuments).where(inArray(kbDocuments.id, ids));
}
