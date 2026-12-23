/**
 * Panel ERP di layar chat (ADR-0051): bentuk data yang boleh sampai ke browser. Tidak ada tabel untuk data ini.
 * Peran dan hak berasal dari ClickERP; `views` dan `actions` hanya memilih bagian yang ditampilkan.
 */
export const ERP_VIEWS = ['summary', 'sales'] as const;
export type ErpView = (typeof ERP_VIEWS)[number];
export const ERP_DRAFT_KINDS = ['inquiry', 'quotation'] as const;
export type ErpDraftKind = (typeof ERP_DRAFT_KINDS)[number];

export const ERP_DOC_LABEL = { quotation: 'Penawaran', order: 'Pesanan', invoice: 'Faktur' } as const;
export type ErpDocType = keyof typeof ERP_DOC_LABEL;

export const ERP_DOC_STATUS = { quotation: 'Penawaran', order: 'Pesanan', unpaid: 'Belum dibayar', partial: 'Dibayar sebagian', paid: 'Lunas', cancelled: 'Dibatalkan', unknown: 'Status lain' } as const;
export const ERP_QUOTATION_STATUS = { draft: 'Draf', sent: 'Terkirim', confirmed: 'Dikonfirmasi', cancelled: 'Dibatalkan', unknown: 'Status lain' } as const;
export const ERP_INQUIRY_STATUS = {
  new: 'Baru', analyzing: 'Menganalisis', matched: 'Produk cocok', sourcing: 'Mencari sumber', quoted: 'Sudah ditawarkan', won: 'Menang', lost: 'Kalah',
  unfulfillable: 'Tidak bisa dipenuhi', cancelled: 'Dibatalkan', unknown: 'Status lain',
} as const;

export interface ErpCandidate { id: number; name: string; company: string | null }
/** Ringkasan (K13): nomor, total, sisa, jatuh tempo, status. Jenis dan mata uang ikut supaya angkanya terbaca. */
export interface ErpSummaryRow { number: string; type: ErpDocType; total: number; residual: number | null; currency: string; dueDate: string | null; status: keyof typeof ERP_DOC_STATUS }
export interface ErpQuotationRow { number: string; date: string | null; total: number; currency: string; validUntil: string | null; status: keyof typeof ERP_QUOTATION_STATUS; url: string | null }
export interface ErpInquiryRow { number: string; date: string | null; status: keyof typeof ERP_INQUIRY_STATUS; url: string | null }

/** Alasan panel tidak bisa menampilkan data. Chat tetap jalan pada semua keadaan ini. */
export type ErpProblem = 'disabled' | 'no_identity' | 'unmapped' | 'no_access' | 'no_match' | 'misconfigured' | 'unavailable';

export type ErpPanel =
  | { state: 'problem'; problem: ErpProblem }
  | { state: 'ambiguous'; candidates: ErpCandidate[]; matchCount: number }
  | {
      state: 'ready'; contact: ErpCandidate; canChangeContact: boolean; views: ErpView[]; actions: ErpDraftKind[];
      summary: ErpSummaryRow[]; quotations: ErpQuotationRow[]; inquiries: ErpInquiryRow[]; hasMore: boolean; fetchedAt: string;
    };

export type ErpDraftResult =
  | { status: 'created'; kind: ErpDraftKind; number: string; url: string | null }
  /** Jawaban ClickERP tidak diterima. Aman diulang dengan requestId yang sama. */
  | { status: 'uncertain' };

export interface ErpPanelConfig { configured: boolean; enabled: boolean; baseUrl: string; appUrl: string; clientId: string | null; canManage: boolean }
/** `secret` hanya ada pada jawaban saat rahasia baru dibuat. */
export type ErpPanelConfigSaved = ErpPanelConfig & { secret?: string };
export type ErpTestResult = { ok: true; mapped: true; userName: string | null; views: ErpView[]; actions: ErpDraftKind[] } | { ok: true; mapped: false } | { ok: false; problem: ErpProblem };
