/** Pembantu murni Status/Story WhatsApp (tanpa DB/Redis agar mudah diuji). */

/** BullMQ menolak jobId berisi ":" (kecuali tepat 3 bagian) — ganti dengan "-". messageId tetap berformat "sts:<id>". */
export function queueJobId(id: string): string {
  return id.replaceAll(':', '-');
}

/** Ubah galat teknis (Baileys/BullMQ/timeout) menjadi kalimat yang bisa dipahami staf. */
export function friendlyStatusError(raw: string | null | undefined): string {
  const m = (raw ?? '').toLowerCase();
  if (!m) return 'Status gagal diposting. Coba lagi beberapa saat.';
  if (m.includes('belum terhubung') || m.includes('connection closed') || m.includes('not connected') || m.includes('tidak terhubung')) return 'WhatsApp belum terhubung. Hubungkan dulu nomornya lalu posting ulang.';
  if (m.includes('macet') || m.includes('timed out') || m.includes('timeout')) return 'WhatsApp tidak merespons (koneksi macet). Sistem merakit ulang koneksi — tunggu sebentar lalu posting ulang. Untuk video, coba file yang lebih kecil.';
  if (m.includes('custom id') || m.includes('jobid')) return 'Antrean pengiriman menolak pekerjaan ini. Hubungi admin dan laporkan galat ini.';
  if (m.includes('413') || m.includes('too large') || m.includes('terlalu besar') || m.includes('size')) return 'Berkas terlalu besar untuk Status WhatsApp. Kecilkan ukuran foto/video (video maks. ±16 MB / 30 detik).';
  if (m.includes('ffmpeg') || m.includes('codec') || m.includes('mime') || m.includes('unsupported')) return 'Format media tidak didukung WhatsApp. Gunakan foto JPG/PNG atau video MP4 (H.264).';
  if (m.includes('enoent') || m.includes('nosuchkey') || m.includes('not found')) return 'Berkas media tidak ditemukan di penyimpanan. Unggah ulang foto/video.';
  if (m.includes('rate') || m.includes('429')) return 'WhatsApp membatasi pengiriman sementara. Tunggu beberapa menit lalu coba lagi.';
  return `Status gagal diposting (${(raw ?? '').slice(0, 120)}). Coba lagi; bila berulang, hubungi admin.`;
}
