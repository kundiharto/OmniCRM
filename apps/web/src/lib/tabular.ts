/** Parser CSV sederhana namun benar untuk tanda kutip ("a, b", "dia bilang ""halo"""). */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const d = delimiter ?? (firstLine.includes('\t') ? '\t' : firstLine.split(';').length > firstLine.split(',').length ? ';' : ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === d) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** Baca file CSV / XLSX menjadi baris sel (string). */
export async function readTableFile(file: File): Promise<string[][]> {
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/browser');
    const rows = (await readSheet(file)) as unknown[][];
    return rows.map((r) => r.map((c) => (c == null ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c))));
  }
  return parseCsv(await file.text());
}

/** Tebak kolom dari judul header (Indonesia/Inggris). */
export function guessColumn(header: string): string {
  const h = header.trim().toLowerCase();
  if (/^(nama|name|full ?name|pelanggan|customer)/.test(h)) return 'name';
  if (/(hp|phone|telepon|telp|nomor|no\.? ?wa|whatsapp|wa)/.test(h)) return 'phone';
  if (/(e-?mail|surel)/.test(h)) return 'email';
  if (/(perusahaan|company|toko|bisnis)/.test(h)) return 'company';
  if (/(tag|label|kategori)/.test(h)) return 'tags';
  if (/(status|lead|prospek|suhu)/.test(h)) return 'leadStatus';
  if (/(consent|setuju|opt|izin)/.test(h)) return 'consent';
  return '';
}

/** Ganti {{nama}} / {{kolom}} dengan nilai baris. */
export function renderVariables(template: string, vars: Record<string, string | undefined>) {
  return template.replace(/\{\{\s*([\w .-]+?)\s*\}\}/g, (m, k: string) => vars[k.toLowerCase()] ?? vars[k] ?? m);
}
