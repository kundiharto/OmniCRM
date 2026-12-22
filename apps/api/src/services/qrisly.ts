/**
 * Qrisly (Komerce/RajaOngkir) — QRIS dinamis (Fase 31).
 * Produksi: https://api.collaborator.komerce.id/user · Sandbox: https://api-sandbox.collaborator.komerce.id/user ; header X-API-Key.
 * POST /api/v1/qrisly/upload-qris (multipart name, qris_image) · POST …/generate-qris {qris_id, amount≥1000, output_type, unique_amount}
 * GET …/payment-status/{history_id} → unpaid|paid|expired|cancelled. Biaya Rp100 per QR (dibebankan penyedia).
 */
import { HttpError } from '../context.ts';
import { devBaseUrl, loadIntegration } from './integrations-store.ts';

export interface QrislyCfg { baseUrl?: string; apiKey: string; env: 'sandbox' | 'production'; qrisId?: string; merchantName?: string; provider?: string; uniqueAmount: boolean }

const base = (env: string, o?: string) => (devBaseUrl(o) ?? (env === 'production' ? 'https://api.collaborator.komerce.id/user' : 'https://api-sandbox.collaborator.komerce.id/user')).replace(/\/$/, '');

async function call(cfg: Pick<QrislyCfg, 'apiKey' | 'env' | 'baseUrl'>, path: string, init: { method?: string; json?: unknown; form?: FormData } = {}) {
  let res: Response;
  try {
    res = await fetch(`${base(cfg.env, cfg.baseUrl)}/api/v1/qrisly/${path}`, {
      method: init.method ?? (init.json || init.form ? 'POST' : 'GET'),
      headers: { 'X-API-Key': cfg.apiKey, ...(init.json ? { 'content-type': 'application/json' } : {}) },
      body: init.form ?? (init.json ? JSON.stringify(init.json) : undefined),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new HttpError(502, `Qrisly tidak dapat dihubungi: ${(err as Error).message.slice(0, 80)}`);
  }
  const j = (await res.json().catch(() => null)) as any;
  if (res.status === 401 || res.status === 403) throw new HttpError(400, 'API key Qrisly ditolak. Periksa key dan lingkungan (sandbox/produksi).');
  if (!res.ok || j?.success === false || j?.meta?.status === 'error') {
    const msg = String(j?.message ?? j?.meta?.message ?? res.statusText);
    if (/insufficient balance/i.test(msg)) throw new HttpError(402, 'Saldo dompet Komerce tidak cukup untuk membuat QRIS (biaya Rp100 per QR). Isi saldo di dashboard Komerce lalu coba lagi.');
    throw new HttpError(502, `Qrisly: ${msg}`);
  }
  return (j?.data ?? j) as any;
}

export async function qrislyCfg(workspaceId: string): Promise<QrislyCfg> {
  const c = await loadIntegration<QrislyCfg>(workspaceId, 'qrisly');
  if (!c?.apiKey) throw new HttpError(400, 'Qrisly belum dikonfigurasi (Pengaturan → Integrasi → Ongkir & QRIS)');
  return { ...c, env: c.env ?? 'sandbox', uniqueAmount: c.uniqueAmount ?? true };
}

export async function uploadQris(cfg: QrislyCfg, name: string, data: Buffer, filename: string, mime: string) {
  const form = new FormData();
  form.append('name', name.slice(0, 100));
  form.append('qris_image', new Blob([data], { type: mime }), filename);
  const d = await call(cfg, 'upload-qris', { form });
  return { qrisId: String(d.qris_id), merchantName: String(d.merchant_name ?? d.name ?? ''), provider: String(d.provider ?? '') };
}

export interface GeneratedQris { historyId: string; qrisString: string; originalAmount: number; finalAmount: number; expiresAt: Date | null }
export async function generateQris(cfg: QrislyCfg, amount: number): Promise<GeneratedQris> {
  if (!cfg.qrisId) throw new HttpError(400, 'Gambar QRIS belum diunggah (Pengaturan → Integrasi → Ongkir & QRIS)');
  if (amount < 1000 || amount > 100_000_000) throw new HttpError(400, 'Nominal QRIS harus antara Rp1.000 dan Rp100.000.000');
  const qid = /^\d+$/.test(cfg.qrisId) ? Number(cfg.qrisId) : cfg.qrisId;
  const d = await call(cfg, 'generate-qris', { json: { qris_id: qid, amount, output_type: 'string', unique_amount: cfg.uniqueAmount } });
  if (!d?.qris_string || d.history_id == null) throw new HttpError(502, 'Qrisly: respons tanpa QRIS');
  const exp = d.expiry_time ? new Date(String(d.expiry_time).replace(' ', 'T') + '+07:00') : null; // zona waktu penyedia: WIB
  return { historyId: String(d.history_id), qrisString: String(d.qris_string), originalAmount: Number(d.original_amount ?? amount), finalAmount: Number(d.final_amount ?? amount), expiresAt: exp && !Number.isNaN(exp.getTime()) ? exp : new Date(Date.now() + 15 * 60_000) };
}

export type QrisStatus = 'unpaid' | 'paid' | 'expired' | 'cancelled';
export async function paymentStatus(cfg: QrislyCfg, historyId: string): Promise<{ status: QrisStatus; paidAt: Date | null; amount: number }> {
  const d = await call(cfg, `payment-status/${encodeURIComponent(historyId)}`);
  const s = String(d.payment_status ?? 'unpaid') as QrisStatus;
  return { status: (['unpaid', 'paid', 'expired', 'cancelled'] as string[]).includes(s) ? s : 'unpaid', paidAt: d.paid_at ? new Date(String(d.paid_at).replace(' ', 'T')) : null, amount: Number(d.amount ?? 0) };
}
