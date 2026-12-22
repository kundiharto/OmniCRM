# ADR-0048 — WhatsApp Business: pembatasan nomor, label, katalog & pesanan

- Status: Accepted. Diterapkan (2026-12-22) · belum diuji dengan akun WhatsApp Business nyata
- **Terkait:** ADR-0015, ADR-0016, ADR-0025, ADR-0036, ADR-0040, ADR-0046, ADR-0047

## Konteks
Audit fitur Baileys 7.2.4 (lihat [cakupan fitur](../phases/whatsapp-baileys-features.md)) menemukan tiga hal bernilai tinggi yang belum dipakai: peringatan pembatasan akun, label, dan katalog/pesanan.

## Keputusan
### 1. Pembatasan nomor
- Gateway meneruskan `connection.update.reachoutTimeLock` dan `message-capping.update`, serta membaca keduanya 20 detik setelah tersambung lalu tiap 6 jam (query baca saja).
- Disimpan di `channels.wa_limits`. Tingkat dihitung saat dibaca (`waLimitLevel`), sehingga pembatasan yang masa berlakunya lewat selesai sendiri.
- Naik tingkat → notifikasi `channel.limited`. Kampanye dijeda dan sequence ditunda pada tingkat "habis"/"dibatasi" (`campaign.pauseOnLimit`, bawaan aktif). Kampanye dilanjutkan manual.

### 2. Label ↔ tag
- Tabel `wa_labels` (label per nomor, dipasangkan ke satu tag) dan `wa_label_chats` (keadaan di HP). Event hanya mencatat; `reconcileLabels` (tiap 15 detik) satu-satunya yang mengubah tag/label.
- Kolom `applied` membedakan "label baru di HP" dari "tag dilepas di CRM", sehingga kedua arah tidak saling membatalkan.
- `walabel.mode`: **mati** (bawaan), dari HP, atau dua arah. Dua arah mengirim maks. 5 perubahan per putaran; bila gagal, jeda 10 menit.
- Chat berlabel yang belum punya kontak tidak membuat kontak dan labelnya tidak dilepas. Label yang dihapus di HP tidak menghapus tag.
- WhatsApp tidak mengirim ulang label lama ke perangkat tertaut. Tombol **Baca ulang dari HP** menghapus penanda versi koleksi `regular` lalu menyinkronkannya; kredensial tidak disentuh, dan penanda dikembalikan bila gagal. Hanya atas permintaan pengguna, maks. sekali per 10 menit.

### 3. Katalog & pesanan
- **Impor** katalog nomor sendiri (maks. 500 produk) ke Produk lewat pratinjau. Dicocokkan lewat `products.wa_product_id`, lalu SKU. Produk yang sudah ada hanya dihubungkan, kecuali pengguna memilih menimpa. Stok tidak diubah.
- **Satuan harga katalog tidak didokumentasikan Baileys**, jadi pengguna memilih harga yang benar dari dua pilihan sebelum impor.
- **Keranjang pelanggan** (`orderMessage`) dan pesan produk kini tampil sebagai teks; sebelumnya dibuang gateway. Tombol "Buat pesanan" membuat pesanan draft. Harga dicocokkan dengan `totalAmount1000` pada pesan; bila tidak cocok, pembuatan ditolak dan staf membuatnya manual.
- Foto hanya diunduh dari host `whatsapp.net`/`fbcdn.net` lewat HTTPS tanpa redirect (ADR-0010).

## Tidak dikerjakan
- Mengirim produk CRM ke katalog WhatsApp (mengubah etalase publik; perlu persetujuan per produk).
- Label per pesan, warna label, dan membuat label baru di HP dari CRM.

## Belum terverifikasi
Semua diuji dengan data tiruan. Yang perlu dicek dengan nomor WhatsApp Business: isi nyata kuota/pembatasan, baca ulang label, perubahan label dari CRM tampil di HP, satuan harga, dan isi keranjang.
