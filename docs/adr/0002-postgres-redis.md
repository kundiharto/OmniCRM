# ADR-0002: PostgreSQL + Redis/BullMQ sebagai infrastruktur wajib

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Instalasi *self-hosted* harus sederhana. Kita butuh data relasional, pencarian teks, (nanti) vektor, antrian kerja dengan rate-limit, dan state realtime singkat.

## Keputusan
- **PostgreSQL 16** sebagai satu-satunya database: data relasional, pencarian (`pg_trgm`), dan vektor (`pgvector`, Fase 5). ORM: **Drizzle** (SQL-first, migrasi eksplisit di `packages/db/migrations`).
- **Redis** untuk antrian **BullMQ**, presence, viewer/typing, pointer round-robin, dan pub/sub.
- Tidak ada infrastruktur wajib lain (tanpa Elasticsearch, tanpa vector DB terpisah, tanpa message broker lain).

## Alternatif yang ditolak
- Vector DB terpisah (Qdrant/Pinecone): menambah komponen; pgvector cukup di skala target.
- Elasticsearch untuk pencarian: berat; `pg_trgm` cukup.

## Konsekuensi
- Backup cukup Postgres (+ storage file). Redis hanya berisi data sementara/antrian.
- Bila skala membesar, komponen dapat dipisah tanpa mengubah kontrak aplikasi.

## Terkait
ADR-0001, ADR-0012
