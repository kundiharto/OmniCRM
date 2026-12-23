/**
 * Berhenti menerima pesan, dua level (ADR-0050). Deterministik, tanpa AI.
 *  - marketing : promosi & pesan massal diblokir (`consent_status = 'opted_out'`);
 *  - all       : hard DNC, semua pesan otomatis & ERP diblokir (`transactional_opt_out`).
 * Permintaan berhenti berlaku untuk ORANGNYA: kontak ganda dengan nomor yang sama ikut diperiksa,
 * sehingga pesan tidak lolos hanya karena dikirim lewat kontak duplikatnya.
 */
import { sql } from 'drizzle-orm';
import { db } from '../context.ts';

export type OptOutLevel = 'none' | 'marketing' | 'all';
export interface OptOutState { marketing: boolean; transactional: boolean; level: OptOutLevel }
export const optOutLevel = (c: { transactionalOptOut: boolean; consentStatus: string }): OptOutLevel => (c.transactionalOptOut ? 'all' : c.consentStatus === 'opted_out' ? 'marketing' : 'none');

/** `phone` = angka saja (628…), dipakai bila tujuan ditulis sebagai nomor. */
export async function optOutState(workspaceId: string, t: { contactId?: string | null; identityId?: string | null; phone?: string | null }): Promise<OptOutState> {
  const contactId = t.contactId ?? null;
  const identityId = t.identityId ?? null;
  const [r] = await db.execute<{ hard: boolean | null; marketing: boolean | null }>(sql`
    with idn as (select identifier, consent_status from contact_identities where id = ${identityId}::uuid and workspace_id = ${workspaceId}),
    phones as (
      select phone as p from contacts where id = ${contactId}::uuid and workspace_id = ${workspaceId}
      union select identifier from idn where identifier ~ '^[0-9]{8,15}$'
      union select ${t.phone ?? null}::text
    )
    select bool_or(c.transactional_opt_out) as hard,
      coalesce(bool_or(c.consent_status = 'opted_out'), false) or exists (select 1 from idn where consent_status = 'opted_out') as marketing
    from contacts c
    where c.workspace_id = ${workspaceId} and c.merged_into_id is null and not c.is_group
      and (c.id = ${contactId}::uuid or c.phone in (select p from phones where p is not null))`);
  const transactional = !!r?.hard;
  const marketing = transactional || !!r?.marketing;
  return { marketing, transactional, level: transactional ? 'all' : marketing ? 'marketing' : 'none' };
}
