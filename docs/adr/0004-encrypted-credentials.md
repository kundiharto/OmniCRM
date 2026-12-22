# ADR-0004: Kredensial terenkripsi AES-256-GCM di database

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Sistem menyimpan rahasia: kredensial sesi WhatsApp (Baileys), token API channel, dan (Fase 5) API key, token OAuth, serta header kustom endpoint AI.

## Keputusan
- Semua rahasia disimpan **terenkripsi AES-256-GCM** (IV acak 12 byte, auth tag) dengan kunci `APP_ENCRYPTION_KEY` (32 byte, dari environment, tidak pernah di DB).
- Rahasia **tidak pernah dikirim ke browser**. UI hanya menampilkan versi tersamar (mis. `••••a1b2`) dan status.
- Kolom terenkripsi diberi akhiran `_enc` (konvensi mulai Fase 5; `wa_auth_keys.value` dan `channels.config_encrypted` adalah pendahulunya).
- Dekripsi hanya dilakukan di proses server yang membutuhkan, tepat sebelum dipakai.

## Alternatif yang ditolak
- Kredensial Baileys di file: hilang saat redeploy container, sulit di-backup, tergeletak di disk.
- Vault eksternal (HashiCorp Vault) sebagai syarat: menambah infrastruktur wajib. Boleh ditambahkan kelak sebagai opsi.

## Konsekuensi
- Kehilangan `APP_ENCRYPTION_KEY` = semua rahasia harus dimasukkan ulang. Kunci wajib di-backup terpisah dari database.
- Rotasi kunci membutuhkan job re-enkripsi (direncanakan Fase 10 — Hardening).

## Terkait
ADR-0008, ADR-0010, ADR-0014
