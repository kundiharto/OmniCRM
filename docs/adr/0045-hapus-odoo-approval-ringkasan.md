# ADR-0045 — Penghapusan integrasi Odoo, Ringkasan bisnis, dan Pusat Approval

- Status: Accepted (2026-12-16)
- Menggantikan sebagian: rancangan Business Command Center 2026-12-09 (`docs/superpowers/specs/2026-12-09-business-command-center-*.md`)

## Konteks
Fase 2 Business Command Center (BCC) membangun integrasi Odoo baca-saja, halaman Ringkasan bisnis (KPI dari cache Odoo), dan Pusat Approval. Pemilik produk memutuskan integrasi Odoo beserta modul yang bergantung padanya tidak dilanjutkan.

## Keputusan
Dihapus:
- **Integrasi Odoo:** paket `packages/odoo`, `services/odoo.ts`, `routes/odoo.ts`, worker `odoo-sync`, tab Pengaturan → Odoo, izin `odoo.*`, parameter Konfigurasi grup "Sinkron Odoo", notifikasi `integration.down` / `integration.drift`, petunjuk `odoo.no_secret`, rotasi kunci `odoo_connections`.
- **Ringkasan bisnis:** halaman `/overview`, `routes/dashboard.ts`, `services/bcc-kpi.ts`, `packages/shared/src/kpi.ts`, izin `dashboards.*`, `finance.view`, `sales_intel.view`, `purchasing.view`, notifikasi `kpi.alert` dan `digest.bcc`.
- **Pusat Approval:** halaman `/approvals`, `routes/approvals.ts`, `services/approvals.ts`, `packages/shared/src/approvals.ts`, izin `approvals.*`, notifikasi `decision.*`.
- **Tabel** (migrasi `0046_remove_odoo_approvals`): `odoo_*` (6), `approval_*` (6), `decision_log`, beserta fungsi `bcc_append_only`.

Dipertahankan:
- **Gerbang persetujuan balasan chat** dan antrean persetujuan kampanye (`approval.*`, `messages.approval_status`, `lifecycle_runs`): fitur lain yang tidak terkait.
- **Perluasan Tugas BCC** (`services/bcc-tasks.ts`, kolom sumber/departemen/SLA pada `tasks`): tidak bergantung pada Odoo.
- **Izin cadangan** `pricing`, `exceptions`, `inventory`, `assistant` untuk modul BCC yang belum dibangun (tercatat di registry fitur sebagai `planned`).

## Konsekuensi
- Data di tabel yang dihapus (koneksi Odoo, cache, log keputusan) hilang di setiap lingkungan yang menjalankan migrasi 0046. Tidak ada commit cadangan sebelum penghapusan.
- Dokumen riset/rancangan lama (`docs/superpowers/specs/2026-12-09-*`, `docs/marketing-os/*`) tetap sebagai catatan sejarah dan tidak lagi mencerminkan kode.
