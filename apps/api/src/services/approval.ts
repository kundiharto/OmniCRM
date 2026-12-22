import { eq } from 'drizzle-orm';
import { users } from '@omni/db';
import { can, type AuthUser } from '../auth.ts';
import { db } from '../context.ts';
import { compileRule } from './gatekeeper.ts';
import { normalizeForSpam } from './spam-normalize.ts';
import { orchestration } from './orchestration.ts';

/**
 * Gerbang persetujuan (ADR-0024 §9). Mengembalikan alasan bila balasan harus ditahan, atau null.
 * Peran dengan izin inbox.approve tidak pernah ditahan (ADR-0027).
 */
export async function approvalReason(user: AuthUser, text: string): Promise<string | null> {
  if (can(user, 'inbox.approve')) return null;
  const cfg = (await orchestration(user.workspaceId)).approvalGate;
  if (cfg.juniorAll) {
    const [u] = await db.select({ s: users.seniority }).from(users).where(eq(users.id, user.id));
    if (u?.s === 'junior') return 'Agent junior — semua balasan perlu persetujuan';
  }
  if (cfg.maxDiscountPct != null) {
    const max = Math.max(...[...text.matchAll(/(?:diskon|potongan|disc(?:ount)?|off)\s*(?:sebesar\s*)?(\d{1,3})\s*%|(\d{1,3})\s*%\s*(?:off|diskon|potongan)/gi)].map((m) => Number(m[1] ?? m[2])), -1);
    if (max > cfg.maxDiscountPct) return `Diskon ${max}% melebihi batas ${cfg.maxDiscountPct}%`;
  }
  const norm = normalizeForSpam(text);
  for (const p of cfg.patterns) {
    const test = compileRule(p.startsWith('/') && p.endsWith('/') ? 'regex' : 'keyword', p.startsWith('/') && p.endsWith('/') ? p.slice(1, -1) : p);
    if (test?.(norm)) return `Mengandung pola sensitif: ${p}`;
  }
  return null;
}
