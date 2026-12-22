/** Antarmuka penyedia kontak eksternal (ADR-0040), pola yang sama dengan penyedia kalender (ADR-0032). */
import type { SyncContact, SyncValues } from '@omni/shared';

export interface RemoteLabel {
  id: string;
  name: string;
}

export interface ContactProvider {
  /** Label/grup/buku alamat yang bisa dipilih sebagai cakupan */
  labels(): Promise<RemoteLabel[]>;
  /** Semua kontak (opsional dibatasi satu label). `externalId` & `etag` terisi. */
  list(label: string | null): Promise<SyncContact[]>;
  create(c: SyncContact, label: string | null): Promise<{ externalId: string; etag: string | null }>;
  /** Ubah HANYA field yang diberikan; properti lain di penyedia dibiarkan utuh. */
  update(externalId: string, etag: string | null, v: Partial<SyncValues>): Promise<{ etag: string | null }>;
  /** Pastikan label tujuan ada (dibuat bila belum) — dipakai saat mengirim kontak CRM */
  ensureLabel?(name: string): Promise<string>;
}
