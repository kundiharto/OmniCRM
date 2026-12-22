# ADR-0001: Monolit modular TypeScript + gateway channel terpisah

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
CRM harus ringan, mudah di-*self-host*, dan dikembangkan tim kecil. Koneksi WhatsApp Baileys bersifat *stateful* dan *long-lived* (WebSocket per nomor), sedangkan API bersifat *stateless* dan sering di-deploy ulang.

## Keputusan
- Seluruh sistem ditulis dalam **TypeScript** dalam satu monorepo (npm workspaces): `apps/*` dan `packages/*`.
- **`apps/api`** adalah monolit modular (modul per domain: auth, users, channels, conversations, CRM, files).
- Komponen *stateful* channel berjalan sebagai **proses terpisah** (`apps/wa-gateway`), berkomunikasi dengan API hanya lewat antrian BullMQ dan Redis pub/sub — tidak lewat pemanggilan fungsi langsung.
- Backend memakai Fastify + Zod; frontend React + Vite (SPA, tanpa SSR).

## Alternatif yang ditolak
- **Microservices penuh:** beban operasional terlalu tinggi untuk target "ringan".
- **Backend non-Node (Go/Elixir):** Baileys hanya tersedia untuk Node.
- **NestJS / Next.js:** boilerplate dan SSR tidak dibutuhkan untuk aplikasi inbox.

## Konsekuensi
- Restart API tidak memutus sesi WhatsApp, dan sebaliknya.
- Gateway channel baru (mis. email IMAP) mengikuti pola yang sama: proses terpisah + antrian.
- Tipe dibagi lewat `packages/shared`, jadi kontrak antarproses tetap terketik.

## Terkait
ADR-0002, ADR-0003, ADR-0005
