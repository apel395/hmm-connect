"""Built-in HMM Connect help topics and search terms."""

import re

TOPICS = (
    (
        "Receiving dari PO",
        ("receiving", "receiving dari po", "receive from po", "terima barang", "menerima barang", "penerimaan barang", "goods receipt"),
        "Buka Purchasing → Receiving. Pilih PO atau sumber yang memenuhi syarat, periksa supplier dan sisa kuantitas, lalu cek tujuan setiap item. Untuk item Warehouse, pilih gudang di lokasi kerja yang sama. Simpan dan submit, lalu ikuti approval dan tindakan yang muncul pada dokumen.",
    ),
    (
        "Receiving dari foto",
        ("receiving photo", "foto receiving", "upload foto", "impor foto", "scan invoice", "photo upload", "save progress", "resume draft"),
        "Buka Purchasing → Receiving dan pilih alur upload foto jika tersedia. Sesudah foto dibaca, periksa item, jumlah, harga, dan PPN sebelum menyimpan. Jika perlu berhenti saat review, gunakan Save Progress. Buka kembali proses dari daftar draft Receiving Photo dengan akun yang sama.",
    ),
    (
        "Purchase Order",
        ("purchase order", "po", "pesanan supplier"),
        "Buka Purchasing → Purchase Order. Pilih sumber PR atau Market List jika berlaku, lalu periksa supplier, kuantitas, harga, dan estimasi pengiriman. Simpan dan submit sesuai alur approval.",
    ),
    (
        "Purchase Requisition dan Market List",
        ("purchase requisition", "pr", "market list", "permintaan pembelian"),
        "Buka Purchasing → Purchase Requisition atau Market List. Catat kebutuhan barang dan kuantitas, periksa lokasi serta department, lalu simpan dan submit agar masuk proses approval.",
    ),
    (
        "Accounts Payable",
        ("accounts payable", "supplier invoice", "invoice supplier", "faktur supplier", "tagihan supplier", "utang", "bayar supplier", "pembayaran supplier", "ap"),
        "Buka Finance → Accounts Payable untuk memeriksa invoice supplier, saldo utang, dan pembayaran. Periksa sumber Receiving serta status invoice sebelum membuat pembayaran. Jurnal pembayaran diproses melalui Journal.",
    ),
    (
        "Accounts Receivable",
        ("accounts receivable", "customer invoice", "invoice customer", "invoice pelanggan", "piutang", "customer payment", "ar"),
        "Buka Finance → Accounts Receivable untuk memeriksa invoice pelanggan, saldo piutang, dan penerimaan pembayaran. Filter pelanggan, tanggal, atau status sesuai pilihan yang tersedia.",
    ),
    (
        "Journal",
        ("journal", "jurnal", "import jurnal", "import journal", "bulk journal", "tutup periode", "locked date", "accounting period", "periode akuntansi"),
        "Buka Finance → Journal. Periksa tanggal, nomor dokumen, business unit, lokasi, akun, serta debit dan kredit. Untuk impor, gunakan template terbaru dari halaman Journal. Jika tanggal terkunci, periksa status Accounting Periods dan akses akun Anda.",
    ),
    (
        "General Ledger",
        ("general ledger", "buku besar", "gl", "ledger"),
        "Buka Finance → Journal → General Ledger. Pilih periode dan scope organisasi, lalu cari berdasarkan akun. Gunakan filter transaksi untuk mempersempit hasil dan Print atau Excel untuk keluaran sesuai filter.",
    ),
    (
        "Trial Balance",
        ("trial balance", "neraca saldo", "tb", "opening balance", "saldo awal"),
        "Buka Finance → Journal → Trial Balance. Pilih periode dan scope organisasi, lalu periksa kolom saldo awal, aktivitas sebelum periode, debit/kredit periode, serta saldo akhir.",
    ),
    (
        "Inventory",
        ("inventory", "persediaan", "stock", "stok", "stock movement", "mutasi stok", "saldo barang"),
        "Buka Inventory → Stock untuk memeriksa saldo barang berdasarkan gudang. Gunakan Stock Movement untuk menelusuri pergerakan masuk dan keluar berdasarkan item serta periode.",
    ),
    (
        "Store Request",
        ("store request", "permintaan gudang", "pengeluaran gudang"),
        "Buka Inventory → Store Request. Pilih gudang dan barang yang diminta, periksa kuantitas, lalu ikuti approval dan pencatatan pengeluaran yang tersedia.",
    ),
    (
        "Stock Opname",
        ("stock opname", "stok opname", "stock count", "hitung fisik"),
        "Buka Inventory → Stock Opname. Pilih gudang, catat hasil hitung fisik, lalu periksa selisih sebelum review atau posting sesuai hak akses.",
    ),
    (
        "Approval",
        ("approval center", "approval", "approve", "persetujuan", "setujui", "status draft"),
        "Buka Approval Center untuk melihat dokumen yang menunggu tindakan Anda. Periksa status, isi dokumen, dan riwayat approval. Save Draft, Submit, Approve, dan Post adalah tindakan terpisah yang muncul sesuai status dan akses akun.",
    ),
    (
        "Laporan",
        ("report", "laporan", "profit loss", "pnl", "laba rugi", "balance sheet", "neraca", "cash flow", "arus kas"),
        "Buka Reports dan pilih laporan. Periksa tanggal, business unit, department untuk Hotel, atau lokasi kerja untuk Project Catering. Jika hasil kosong, cek filter dan status dokumen sumber.",
    ),
    (
        "Akses menu",
        ("menu hilang", "tombol hilang", "tidak muncul", "menu missing", "button missing", "permission", "akses", "cari menu", "search menu"),
        "Gunakan ikon pencarian di header untuk menemukan menu yang tersedia bagi akun Anda. Jika menu atau tindakan tidak muncul, periksa role, lokasi aktif, serta status dokumen bersama administrator.",
    ),
    (
        "Point of Sales",
        ("pos", "point of sales", "kasir restoran", "register pos", "outlet operations"),
        "Buka Point of Sales → Register untuk membuka kasir, Outlet Operations untuk melihat operasional outlet, atau Sales untuk melihat penjualan. Periksa outlet aktif dan tindakan yang tersedia untuk akun Anda.",
    ),
)

HELP_REPLY = (
    "Saya bisa membantu penggunaan HMM Connect. "
    "Coba tanyakan tentang Receiving, upload foto, Accounts Payable, General Ledger, "
    "Inventory, atau menu yang ingin Anda cari."
)


def _normalized(text: str) -> str:
    return " ".join(re.findall(r"[^\W_]+", text.casefold()))


def _match_topics(question: str) -> list[tuple[str, str]]:
    normalized = f" {_normalized(question)} "
    scores = []
    for title, terms, answer in TOPICS:
        score = max((len(term.split()) for term in terms if f" {term} " in normalized), default=0)
        if score:
            scores.append((score, title, answer))
    best = max((score for score, _, _ in scores), default=0)
    return [(title, answer) for score, title, answer in scores if score == best]


def answer_question(question: str, previous_question: str | None = None) -> str:
    matches = _match_topics(question)
    if not matches and previous_question and _normalized(question) in {
        "lalu", "langkah berikutnya", "selanjutnya", "bagaimana selanjutnya",
        "bagaimana berikutnya", "apa selanjutnya", "what next", "next step",
    }:
        matches = _match_topics(previous_question)

    if len(matches) == 1:
        return matches[0][1]
    if matches:
        labels = ", ".join(title for title, _ in matches)
        return f"Topik mana yang ingin Anda buka? {labels}."
    return HELP_REPLY
