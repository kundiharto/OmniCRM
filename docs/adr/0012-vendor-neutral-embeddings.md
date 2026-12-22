# ADR-0012: Embedding vendor-neutral

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Knowledge base (RAG) memerlukan embedding. Model embedding berbeda dimensi dan tidak saling kompatibel; vendor tidak boleh terkunci.

## Keputusan
- Setiap vektor disimpan bersama `embedding_model_id` dan `dimensions`. Pencarian hanya membandingkan vektor dari model yang sama.
- Mengganti model embedding = **job re-index** latar ke model baru, lalu peralihan atomik; bukan migrasi skema.
- Embedding knowledge base global **selalu** memakai sumber milik workspace (bukan sumber pribadi user), agar indeks konsisten untuk semua staf.
- Penyedia embedding lewat adapter yang sama (ADR-0007): API vendor, endpoint kompatibel OpenAI (`/embeddings`), atau model lokal.

## Konsekuensi
- Kolom/tabel vektor dikelompokkan per dimensi (mis. tabel per model aktif) agar indeks pgvector efisien.

## Terkait
ADR-0002, ADR-0007, ADR-0009
