# Purchasing dan inventory

[Kembali ke dokumentasi](README.md)

## Item Master

Hotel Items dan Catering Items adalah katalog terpisah. Barang BUY dipisahkan dari item SELL. Item yang dibeli sebagai aset tetap tetap harus ada di BUY Item Master, lalu terhubung ke register Fixed Assets.

Urutan setup:

1. Pilih katalog dan jenis item yang benar.
2. Pilih group dan subgroup yang sudah disepakati. Kode item dipreview setelah pilihan tersebut; server mengalokasikan kode ketika save.
3. Isi nama dan unit/UOM. Pengguna dapat mengetik unit yang dibutuhkan; konversi antarunit tetap perlu konsisten.
4. Tentukan treatment dan pemetaan akun terkait.
5. Isi referensi harga dan tax profile sebagai referensi, bukan bukti pajak transaksi.

Harga referensi dapat berasal dari pembelian terakhir atau rata-rata dan dapat disesuaikan saat PO/receiving. Harga tersebut tidak otomatis menjadi nilai perolehan aset atau saldo stock.

| Treatment | Tujuan | Dampak fisik |
| --- | --- | --- |
| STOCK | Persediaan pada warehouse sesuai lokasi | Kuantitas dan nilai gudang berubah pada proses posting |
| DIRECT_USE | Pemakaian langsung ke department/expense | Tidak membuat warehouse IN/OUT |
| FIXED_ASSET | Akuisisi aset dan register | Mengikuti integrasi aset, bukan pemakaian stock biasa |

Barang seperti sayuran atau makanan siap konsumsi tidak boleh dikelompokkan sebagai furniture hanya karena kode lama. Klasifikasi harus mengikuti identitas dan penggunaan barang. Perubahan master tidak otomatis memperbaiki histori stock/jurnal yang sudah diposting.

## Rantai dokumen

~~~mermaid
flowchart TD
  PR["Purchase Requisition"] --> PO["Purchase Order"]
  ML["Market List disetujui"] --> PO
  ML --> RR["Receiving"]
  PO --> RR
  RR --> SI["Supplier Invoice"]
  SI --> PAY["Payment"]
~~~

Market List dapat diterima langsung tanpa membuat PO tambahan. Supplier dan organisasi sumber tetap harus jelas. Alokasi kuantitas ML dibagi dengan PO yang belum dibatalkan dan direct receiving agar tidak diterima dua kali.

## PR, ML, dan PO

**PR** mencatat kebutuhan dari pemohon/department. **ML** melayani pembelian market list. **PO** mencatat pesanan supplier, harga, kuantitas, dan estimasi pengiriman.

PR/ML/PO mengikuti approval yang dikonfigurasi. PO dari PR tidak boleh bertanggal sebelum request PR; tanggal yang sama diperbolehkan.

Untuk mengulangi kebutuhan, buka detail PR lalu pilih **Copy PR**. Sistem langsung membuat PR **DRAFT** dengan nomor baru dan pemohon pengguna saat ini, lalu membuka draft tersebut. Tanggal request/expiry, organisasi, catatan, item, kuantitas, estimasi harga, dan pengaturan pajak disalin; periksa dan edit sebelum submit. Approval, lampiran, identitas impor/referensi eksternal, dan hubungan PO tidak disalin. PR asli tidak berubah. Memerlukan permission `pr.view` dan `pr.create` serta akses lokasi sumber.

Saat membuat PO:

1. Pilih sumber jika berasal dari PR atau ML.
2. Periksa supplier, unit, lokasi, department, dan estimasi pengiriman.
3. Periksa item, UOM, kuantitas, referensi harga, dan harga yang disepakati.
4. Save, submit, dan selesaikan approval.
5. Gunakan sisa pesanan sebagai dasar receiving.

Riwayat harga membantu pembanding; pengguna tetap bertanggung jawab atas harga dokumen yang disimpan.

## Receiving normal

Calon receiving dari PO memperlihatkan estimasi pengiriman dan sisa item. Kuantitas dari PO dibatasi oleh sisa yang diizinkan, termasuk toleransi yang berlaku.

1. Pilih PO atau ML yang memenuhi syarat, atau sumber yang didukung.
2. Periksa supplier dan dimensi sumber.
3. Tujuan setiap baris otomatis mengikuti treatment Item Master. Ikon Special Case pada baris dapat mengubah Warehouse/Direct Use untuk kondisi khusus, disertai alasan. Pilihan tersebut hanya berlaku pada penerimaan ini dan tidak mengubah master. Untuk Direct Use, periksa department dan akun tujuan. Item peralatan operasional dapat memakai akun posting aktif di bawah `100-900` yang dipilih di Item Master.
4. Warehouse receiving memerlukan warehouse pada work location yang sama.
5. Simpan dan submit. **Receiving normal mengambil tanggal server saat submit**, dengan tanggal bisnis Asia/Jakarta.
6. Selesaikan approval oleh **dua approver berbeda**.
7. Jalankan tindakan posting sesuai permission dan alur finance.

Posting receiving dan posting jurnal sumber adalah tahap yang perlu dilihat terpisah. Integrasi receiving dapat menyiapkan jurnal DRAFT; pastikan status jurnal sumber sebelum menganggap nilai sudah masuk GL.

## Historical Entry

Historical Entry mencatat penerimaan lama yang sah sejak **1 Januari 2026** dan sebelum hari ini. Memerlukan permission receiving.post, tanggal yang pasti, serta accounting period terbuka sesuai kebijakan backdate.

Alur khususnya adalah **Draft → Post**, tanpa approval receiving normal. Ini bukan cara melewati period yang sudah ditutup. Receiving tahun 2025 tetap tidak dimasukkan.

Untuk memperbaiki tanggal Historical Entry yang sudah posted, Administrator membuka **Edit Receiving**, mengubah **Receipt Date**, mengisi alasan koreksi, lalu memilih **Save Historical Correction**. Server memeriksa periode tanggal lama dan baru; tanggal harus sejak 1 Januari 2026 dan sebelum hari ini. Tanggal jurnal draft dan tanggal penerimaan pada invoice otomatis yang belum dikonfirmasi mengikuti koreksi.

Tanggal invoice historis dapat mendahului atau mengikuti kedatangan barang. Saat seed, tanggal atau mapping yang belum jelas harus dilaporkan; jangan menebak supplier, unit conversion, atau lokasi.

## Tax dan invoice supplier

Tax profile item adalah referensi. Receiving tidak boleh memaksa PPN hanya karena item ditandai taxable. Bukti dan jumlah pajak aktual diverifikasi di AP/Supplier Invoice. Jika catatan historis tidak mencantumkan pajak, jangan menciptakan angka pajak.

Supplier non-PKP tidak otomatis diperlakukan sebagai pemungut PPN. Pastikan tax treatment transaksi mengikuti dokumen yang tersedia.

## Stock dan Stock Movement

Stock menampilkan saldo kuantitas, average cost, dan nilai. Gunakan warehouse, akun inventory, item, serta rentang tanggal sesuai kebutuhan. Account total membantu mencocokkan nilai persediaan.

Stock Movement adalah histori item:

| Kolom | Arti |
| --- | --- |
| Item code / name | Identitas barang pada kolom terpisah |
| Event | IN atau OUT |
| Source document | Dokumen penyebab movement |
| Quantity | Kuantitas event |
| Cost / value | Nilai yang terkait event |
| Remaining | Saldo berjalan item per warehouse |

Remaining dihitung dari histori lengkap; menyempitkan filter tanggal/sumber tidak mengulang saldo dari nol. Buka stock card untuk penelusuran item dan warehouse.

Stock age dan age class tidak ditampilkan di daftar Stock utama. Analisis aging memperkirakan sisa lapisan FIFO: fast sampai 30 hari, slow setelahnya sampai enam bulan kalender, dead lebih dari enam bulan. Ini estimasi umur stock, bukan bukti lot fisik atau ukuran frekuensi penjualan. Pembelian baru tidak menghapus umur sisa barang lama.

## Store Request dan pengeluaran gudang

Request Date adalah tanggal permintaan; Issue Date adalah tanggal barang benar-benar dikeluarkan gudang. Request saja tidak mengurangi stock.

1. Buat request dengan item, kuantitas, department, dan tanggal.
2. Submit dan selesaikan approval.
3. Warehouse memeriksa ketersediaan dan tanggal pengeluaran.
4. Posting Store Issue mengubah stock, jurnal, dan GL dalam transaksi yang sama.

Posting ganda ditolak. Tanggal mundur mengikuti accounting period/backdate policy, bukan bebas diubah setelah barang keluar.

## Stock Opname

Department wajib dipilih. Pengguna dengan lokasi terbatas memasukkan **blind count**: system quantity, nilai cost, dan variance tidak dikirim pada response dan print yang mereka akses. Reviewer yang memiliki akses lokasi tanpa pembatasan dapat melihat pembanding.

Alur: input hasil fisik → submit/approval → review → post.

- Shortage: debit COGS/expense yang dipetakan, credit inventory.
- Surplus: sisi sebaliknya.
- Tidak ada variance: tidak membuat jurnal nol.
- Snapshot stock/cost yang sudah berubah, mapping kosong, atau cost tidak valid dapat menghentikan posting.
- Unpost yang memenuhi syarat mengembalikan stock dan membatalkan dampak GL sumber. Aktivitas stock lanjutan dapat mencegah reversal yang tidak aman.

Print stock opname tidak menampilkan Officer. Blind count juga berlaku pada print.

## Dokumen gagal dan penutupan

Accounting Periods menampilkan dokumen purchasing yang belum selesai. Informasi tersebut tidak otomatis mengoreksi saldo.

Purchasing Reports menyediakan Unfinished/Archive. Arsip hanya berlaku pada dokumen gagal/dibatalkan yang tidak memiliki bukti downstream. Restore mempertahankan status dan audit; archive bukan penghapusan fisik.

## Checklist akhir hari

Periksa receiving yang menunggu approval/posting, jurnal receiving yang masih draft, selisih stock card terhadap stock, issue yang belum diposting, dan dokumen yang belum memiliki supplier invoice. Gunakan source link untuk memeriksa penyebab sebelum membuat koreksi.

### Foto Receiving historis

Buka **Receiving → Upload Receiving Photos**, lalu unggah semua halaman satu dokumen pembelian (misalnya Receiving Report, invoice supplier, struk atau Bukti Pembelian, PO, atau surat jalan) sebagai JPEG atau PNG. Maksimal 12 halaman, 4 MB per halaman, dan 24 MB per dokumen. Halaman dapat ditambah bertahap dan diurutkan sebelum **Read Photos**. Setelah unggahan selesai, tinggalkan halaman bila perlu dan buka kembali hasil di **Recent photo drafts**. Gunakan **Save progress & close** untuk menyimpan perubahan sebelum seluruh kolom dan pencocokan item selesai. Buka kembali dari **Recent photo drafts** untuk melanjutkan. Halaman akan meminta konfirmasi bila ditinggalkan saat ada perubahan yang belum disimpan. Periksa foto dan hasil pembacaan sebelum memilih supplier, katalog BUY, unit bisnis, lokasi, departemen, dan gudang sesuai tujuan item.

Periksa **Receipt Date** di bagian atas. Tanggal ini berlaku untuk semua item dalam draft. Periksa juga supplier dan **Delivery Note / Reference**. Untuk **Receiving Report**, pembacaan memakai **Qty RR** jika tersedia. Untuk **Purchase Order**, konfirmasi tanggal dan jumlah yang benar-benar diterima. Isi kolom yang kosong berdasarkan dokumen atau catatan penerimaan.

Sistem mencocokkan item dengan kode, nama, dan satuan di katalog BUY yang dipilih. Cocokkan kandidat yang perlu ditinjau sebelum membuat item. Jika satuan dokumen berbeda dari Item Master, periksa konversi kuantitas dan harga satuan. Administrator dapat memakai **Create Item Master** untuk item yang belum ditemukan. **Add from Photos** di katalog Hotel dan Catering juga memeriksa item yang sudah ada.

**Save Receiving Draft** menyimpan satu draft untuk dokumen tersebut sesuai aturan periode Historical Entry. Foto sumber disimpan di **Supporting Documents**. PPN per item diisi dari persentase yang tercetak atau dihitung dari Total PPN dan nilai DPP item. Periksa baris yang ditandai dan koreksi PPN bila diperlukan. Bandingkan subtotal, PPN, dan grand total hasil perhitungan dengan angka cetak. Jika berbeda, periksa nomor halaman, nomor baris, dan DPP item yang ditandai. Untuk hasil pembacaan lama, gunakan **Re-read and check totals**. Tinjau pajak di AP bersama invoice supplier.

## Create Purchase Requisition (PR)

1. Buka **Purchasing → Purchase Requisition** dan klik **Create**.
2. Periksa **Business Unit**, **Location**, dan **Department**. Kolom yang sudah ditetapkan melalui akun dapat terisi otomatis dan terkunci.
3. Periksa **Request Date**. Jika mengisi **Valid Until**, pilih tanggal yang sama atau setelah Request Date. Isi **Purpose / Notes** jika diperlukan.
4. Tambahkan item dan isi jumlah yang diminta. Periksa satuan pada baris item.
5. Klik **Create Purchase Requisition** untuk menyimpan draft.
6. Buka nomor PR yang baru dibuat dan klik **Submit** jika tindakan tersebut tersedia. Buka detail PR untuk melihat status workflow dan approver saat ini.

Jika **Create** atau **Submit** tidak muncul, periksa akses akun dan status PR. PR yang sudah dikirim mengikuti alur approval yang dikonfigurasi.

## Supplier Returns

Buka **Inventory → Supplier Returns**. Cari dokumen Receiving sumber dan periksa sisa kuantitas yang dapat dikembalikan. Isi tanggal, alasan, dan kuantitas retur. Periksa kembali bahwa barang, gudang, dan dokumen sumber sesuai sebelum memproses retur.

Periksa status retur dan penyelesaian terkait pada dokumen. Barang pengganti dan kredit supplier mengikuti tindakan yang tersedia pada retur. Gunakan **Inventory → Stock Movement** untuk menelusuri pergerakan dengan jenis **Retur supplier** atau **Barang pengganti**.

## Stock Adjustment

Buka **Inventory → Stock Adjustment** untuk koreksi saldo gudang seperti kerusakan, kedaluwarsa, barang ditemukan, atau kesalahan pencatatan. Pilih warehouse dan tanggal, masukkan alasan, lalu periksa saldo sistem dan kuantitas setelah koreksi untuk setiap item. Simpan dan tinjau draft sebelum melakukan tindakan posting yang tersedia untuk akun Anda.

Gunakan **Stock Opname** untuk mencatat dan meninjau hasil hitung fisik satu gudang.

## Suppliers, Warehouses, dan Item Master

Gunakan **Master Data → Suppliers** untuk memeriksa master supplier dan **Master Data → Warehouses** untuk memeriksa gudang dan lokasi. Untuk katalog, pilih **Hotel Buy Items**, **Catering Buy Items**, **Hotel Sell Items**, atau **Catering Sell Items** sesuai unit bisnis dan tujuan item.
