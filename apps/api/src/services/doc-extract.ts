/** Ekstraksi teks dokumen untuk Pengetahuan AI (Fase 30, ADR-0038): PDF, DOCX, TXT/MD/CSV. Semua dijalankan lokal. */
/** Tanpa dependensi ke context (DB/Redis) agar bisa diuji murni; rute memetakannya ke HttpError. */
export class DocError extends Error {
  status = 400;
}

export const MAX_DOC_BYTES = 15 * 1024 * 1024;
export const MAX_DOC_CHARS = 100_000;

export type DocKind = 'pdf' | 'docx' | 'text';

/** Deteksi dari isi (magic bytes) lalu ekstensi — bukan dari Content-Type kiriman klien. */
export function detectDocKind(name: string, data: Buffer): DocKind | null {
  if (data.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (data.subarray(0, 2).toString('latin1') === 'PK' && ext === 'docx') return 'docx';
  if (['txt', 'md', 'csv'].includes(ext) && !data.subarray(0, 2048).includes(0)) return 'text';
  return null;
}

const clean = (t: string) => t.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

export async function extractText(name: string, data: Buffer): Promise<{ kind: DocKind; text: string; pages?: number }> {
  const kind = detectDocKind(name, data);
  if (!kind) throw new DocError('Format tidak didukung. Gunakan PDF, DOCX, TXT, MD, atau CSV.');
  try {
    if (kind === 'text') return { kind, text: clean(data.toString('utf8')).slice(0, MAX_DOC_CHARS) };
    if (kind === 'docx') {
      const mammoth = await import('mammoth');
      const r = await mammoth.extractRawText({ buffer: data });
      return { kind, text: clean(r.value).slice(0, MAX_DOC_CHARS) };
    }
    const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(data));
    const r = await pdfText(pdf, { mergePages: true });
    return { kind, text: clean(Array.isArray(r.text) ? r.text.join('\n\n') : r.text).slice(0, MAX_DOC_CHARS), pages: r.totalPages };
  } catch (err) {
    if (err instanceof DocError) throw err;
    throw new DocError(`Gagal membaca dokumen: ${(err as Error).message.slice(0, 120)}`);
  }
}
