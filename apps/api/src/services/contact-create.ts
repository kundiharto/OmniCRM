/** Pembuatan kontak terpusat untuk jalur "bukan form kontak": dari dialog relasi & kartu keputusan (ADR-0040). */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { contactTags, contacts, tags } from '@omni/db';
import { SALUTATIONS, normalizePhone } from '@omni/shared';
import type { AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { addressSchema, applyResolved, resolveAddress } from './address.ts';

export const newContactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(40).nullish(),
  email: z.string().trim().max(200).nullish(),
  company: z.string().trim().max(120).nullish(),
  salutation: z.enum(SALUTATIONS).nullish(),
  address: addressSchema.optional(),
  tagIds: z.array(z.string().uuid()).max(20).optional(),
  leadStatusId: z.string().uuid().nullish(),
  dob: z.object({ day: z.number().int().min(1).max(31), month: z.number().int().min(1).max(12), year: z.number().int().min(1900).max(2100).nullish() }).nullish(),
});
export type NewContactInput = z.infer<typeof newContactSchema>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validasi & normalisasi saluran. Nomor/email salah ditolak (bukan diam-diam dikosongkan). */
export function normalizeChannels(b: { phone?: string | null; email?: string | null }) {
  const phone = b.phone?.trim() ? normalizePhone(b.phone) : null;
  if (b.phone?.trim() && !phone) throw new HttpError(400, 'Nomor telepon tidak valid');
  const email = b.email?.trim().toLowerCase() || null;
  if (email && !EMAIL.test(email)) throw new HttpError(400, 'Format email tidak valid');
  return { phone, email };
}

/** Kontak lain (bukan `exceptId`, bukan hasil gabung/terhapus) yang memakai nomor atau email yang sama. */
export async function findDuplicateContact(workspaceId: string, ch: { phone: string | null; email: string | null }, exceptId?: string) {
  if (!ch.phone && !ch.email) return null;
  const conds = [ch.phone ? eq(contacts.phone, ch.phone) : undefined, ch.email ? sql`lower(${contacts.email}) = ${ch.email}` : undefined].filter(Boolean);
  const [row] = await db
    .select({ id: contacts.id, name: contacts.name, phone: contacts.phone, email: contacts.email, channelDisplayName: contacts.channelDisplayName })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), exceptId ? sql`${contacts.id} <> ${exceptId}` : undefined, sql`(${sql.join(conds as never[], sql` or `)})`))
    .limit(1);
  return row ?? null;
}

export async function validTagIds(workspaceId: string, ids: string[] | undefined) {
  if (!ids?.length) return [];
  const rows = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, workspaceId), inArray(tags.id, ids)));
  return rows.map((r) => r.id);
}

/** Kolom kontak dari isian (tanpa insert) — dipakai membuat kontak baru maupun melengkapi calon kontak. */
export async function contactColumns(b: NewContactInput, ch: { phone: string | null; email: string | null }) {
  const address = b.address ? applyResolved({ customAttrs: {}, countryCode: null, regionCode: null, postalCode: null }, await resolveAddress(b.address)) : {};
  return {
    name: b.name,
    phone: ch.phone,
    email: ch.email,
    company: b.company || null,
    salutation: b.salutation ?? null,
    ...(b.leadStatusId ? { leadStatusId: b.leadStatusId } : {}),
    ...(b.dob ? { dobDay: b.dob.day, dobMonth: b.dob.month, dobYear: b.dob.year ?? null } : {}),
    ...address,
  };
}

export async function attachTags(contactId: string, tagIds: string[]) {
  if (tagIds.length) await db.insert(contactTags).values(tagIds.map((tagId) => ({ contactId, tagId }))).onConflictDoNothing();
}

/** Buat kontak terverifikasi baru atas nama `me`. Duplikat nomor/email → 409 beserta kontak yang sudah ada. */
export async function createVerifiedContact(me: AuthUser, b: NewContactInput, source: string, opts: { requireChannel?: boolean } = {}) {
  const ch = normalizeChannels(b);
  if (opts.requireChannel && !ch.phone && !ch.email) throw new HttpError(400, 'Isi nomor HP atau email');
  const dup = await findDuplicateContact(me.workspaceId, ch);
  if (dup) throw new HttpError(409, `Kontak dengan nomor/email ini sudah ada (${dup.name ?? dup.channelDisplayName ?? 'tanpa nama'}). Pilih kontak yang sudah ada.`, undefined, { duplicateOf: { id: dup.id, name: dup.name ?? dup.channelDisplayName } });
  const cols = await contactColumns(b, ch);
  const [row] = await db
    .insert(contacts)
    .values({ ...cols, workspaceId: me.workspaceId, ownerUserId: me.dataScope === 'workspace' ? null : me.id, source, verificationStatus: 'verified', verificationDecidedAt: new Date(), verificationDecidedBy: me.id })
    .returning();
  await attachTags(row!.id, await validTagIds(me.workspaceId, b.tagIds));
  return row!;
}
