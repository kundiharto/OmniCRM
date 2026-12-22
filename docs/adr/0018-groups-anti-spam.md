# ADR-0018: Grup WhatsApp & anti-spam

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Saat ini pesan grup sengaja diabaikan oleh gateway. Fase 7 (kirim ke grup) dan Fase 8 (kelola grup, anti-spam) membutuhkan dukungan grup tanpa membanjiri Inbox dan tanpa tindakan moderasi yang membahayakan nomor.

## Keputusan
- **Grup di Inbox bersifat opsional per channel** (default: mati). Bila aktif, grup tampil sebagai percakapan bertipe `group`; anggota menjadi identitas kontak.
- **Anti-spam hanya berlaku pada grup tempat nomor kita adalah admin** (diperiksa dari metadata grup sebelum setiap tindakan).
- Aturan dapat diatur per grup: tautan (dengan allowlist domain), pesan berulang, banjir pesan per anggota per menit, pesan terusan massal, kata kunci terlarang, masa percobaan anggota baru.
- **Mode:** `monitor` (default — hanya mencatat & memberi tahu admin) atau `enforce`.
- **Tindakan:** hapus pesan untuk semua, peringatan, keluarkan anggota. Admin grup & nomor dalam whitelist dikecualikan.
- Setiap tindakan dicatat di `group_moderation_actions` (aturan pemicu, bukti ringkas, tindakan, pelaku sistem/staf) dan dapat ditinjau di menu **Anti-Spam Grup**; tindakan yang dapat dibalik (mis. mengundang ulang anggota) disediakan dari layar tinjauan.
- Tindakan moderasi memiliki **rate limit** sendiri agar nomor tidak ditandai melakukan aktivitas abnormal.
- Hanya tersedia pada engine yang mendukung (ADR-0016) — saat ini Baileys.

## Konsekuensi
- Ingest perlu membedakan pesan grup vs pribadi dan menghormati pengaturan "grup di Inbox".
- Aturan consent (ADR-0015) juga berlaku untuk pesan marketing ke grup.

## Terkait
ADR-0015, ADR-0016, ADR-0017
