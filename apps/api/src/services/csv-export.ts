import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../context.ts';
import type { AuthUser } from '../auth.ts';
import { maskPayload } from './masking.ts';
import { audit } from './audit.ts';

/**
 * Ekspor CSV terpusat (ADR-0041): izin *.export, penyamaran peran, kebal injeksi formula, dan tercatat di audit log.
 * Ekspor massal hanya untuk peran ber-cakupan data "seluruh workspace" (tidak ada jalan memotong data scope lewat CSV).
 */
export function assertCanBulkExport(me: AuthUser) {
  if (me.dataScope !== 'workspace') throw new HttpError(403, 'Ekspor massal hanya untuk peran dengan cakupan data seluruh workspace');
}

const cell = (v: unknown) => {
  let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export async function sendCsv(req: FastifyRequest, reply: FastifyReply, me: AuthUser, name: string, target: string, head: string[], rows: Record<string, unknown>[]) {
  const masked = rows.map((r) => maskPayload(r, me.masked));
  const keys = Object.keys(rows[0] ?? Object.fromEntries(head.map((h) => [h, ''])));
  const lines = masked.map((r) => keys.map((k) => cell(r[k])).join(','));
  await audit(me, `${target}.export`, target, null, null, { rows: rows.length }, req.ip);
  return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}.csv"`).send(`﻿${[head.join(','), ...lines].join('\r\n')}`);
}
