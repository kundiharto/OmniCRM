# Fase 2 & 3 — WhatsApp Cloud API & channel lain

- **Status:** Selesai diimplementasikan (2026-12-07). Diuji end-to-end dengan server tiruan lokal (Graph API, Telegram Bot API, SMTP); **belum** diverifikasi terhadap akun provider sungguhan.
- **ADR:** 0001, 0003, 0004, 0016

## Arsitektur
| Komponen | Peran |
|---|---|
| `packages/channels` | Adapter per channel (`HttpChannelAdapter`): konfigurasi (Zod), verifikasi webhook, parsing, unduh media, kirim, tes koneksi, polling. Registry di `src/index.ts`. |
| `apps/api` `/api/webhooks/:type/:channelId` | Hanya verifikasi (handshake GET, tanda tangan atas body mentah) lalu antrikan ke `webhook-raw`. Respons cepat ke provider. |
| `apps/worker` | Proses latar baru: `webhook-raw` (parse + unduh media → `channel-events`), `channel-out` (kirim via adapter → status), poller (Telegram polling, IMAP). |
| `/api/public-files/:exp/:sig/*` | URL lampiran bertanda tangan & berbatas waktu (untuk Instagram yang hanya menerima media via URL). |

Kredensial channel disimpan terenkripsi di `channels.config_encrypted`; field rahasia tidak pernah dikirim ke browser (ditampilkan `••••xxxx`). Base URL provider hanya dapat dioverride lewat environment (`META_GRAPH_BASE_URL`, `TELEGRAM_API_BASE_URL`) untuk pengujian — tidak dapat diisi pengguna.

## Per channel
| Channel | Masuk | Keluar | Catatan |
|---|---|---|---|
| **WhatsApp Cloud API** | Webhook (`X-Hub-Signature-256`) — teks, media, lokasi, kontak, balasan tombol/list/template | Teks, media (upload ke Meta), template, tombol (≤3) / list (≤10) | Jendela 24 jam ditegakkan di server; template disinkron dari WABA (`message_templates`), hanya `APPROVED` yang bisa dikirim; status sent/delivered/read/failed |
| **Telegram** | Polling `getUpdates` (default, tanpa URL publik) atau webhook (`X-Telegram-Bot-Api-Secret-Token`) | Teks, media, inline keyboard | Hanya chat pribadi; grup diabaikan; tidak ada status terkirim/dibaca dari Telegram |
| **Messenger** | Webhook halaman — teks, lampiran, quick reply, postback, status delivered | Teks, media (multipart), quick replies (≤13) | Gema pesan halaman (`is_echo`) diabaikan: pesan yang dibalas langsung dari Facebook Page Inbox **tidak** tampil di CRM |
| **Instagram DM** | Webhook `instagram` — teks, lampiran | Teks, gambar/video/audio **via URL publik bertanda tangan** | Wajib `PUBLIC_BASE_URL` untuk lampiran; dokumen tidak didukung Instagram; pilihan interaktif dikirim sebagai teks bernomor (ADR-0016) |
| **Email** | IMAP polling (default 60 dtk), mulai dari email baru (tanpa impor riwayat) | SMTP dengan `In-Reply-To`/`References` & subjek `Re:` | Satu percakapan per alamat pengirim; kutipan balasan lama dipangkas; auto-reply (`Auto-Submitted`, `Precedence`) diabaikan untuk mencegah loop |

## Uji yang dijalankan
- Cloud API: handshake benar/salah (200/403), tanda tangan salah (401), pesan teks + gambar masuk (media diunduh), webhook dobel tidak menggandakan pesan, kirim teks & media, status `read` tidak turun ke `delivered`, teks di luar 24 jam ditolak (409), template `PENDING` ditolak, template `APPROVED` terkirim dengan parameter, nomor tidak valid → `failed` tanpa retry.
- Telegram: tes koneksi (`@bot`), polling pesan teks & foto, pesan grup diabaikan, balasan terkirim dengan ID `chat:message`.
- Messenger & Instagram: tes koneksi, webhook bertanda tangan, gema diabaikan, balasan terkirim ke endpoint yang benar.
- Email: parser (pangkas kutipan, abaikan auto-reply, lampiran, header thread), balasan SMTP dengan header thread yang benar, kontak dibuat dengan nama & email.

## Belum tercakup
- IMAP diuji hanya pada level parser (tidak ada server IMAP di lingkungan uji).
- Penandaan "dibaca" ke provider saat staf membuka chat.
