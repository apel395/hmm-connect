import userGuide from "../../../docs/user-guide.md?raw";
import purchasing from "../../../docs/purchasing-inventory.md?raw";
import finance from "../../../docs/finance-accounting.md?raw";
import reports from "../../../docs/reporting.md?raw";

export type ManualTopic = {
  title: string;
  chapter: string;
  answer: string;
};

const documents = [userGuide, purchasing, finance, reports];
const aliases: Record<string, string[]> = {
  "Create Purchase Requisition (PR)": ["pr", "buat pr", "create pr", "permintaan pembelian", "purchase requisition"],
  "PR, ML, dan PO": ["ml", "po", "market list", "purchase order", "pesanan supplier"],
  "Receiving normal": ["terima barang", "menerima barang", "barang dari po", "goods receipt", "penerimaan barang"],
  "Foto Receiving historis": ["upload foto", "photo upload", "scan invoice", "save progress", "foto receiving", "impor foto"],
  "Stock dan Stock Movement": ["stok", "saldo stok", "mutasi stok", "kartu stok", "stock card"],
  "Store Request dan pengeluaran gudang": ["store issue", "permintaan gudang"],
  "Stock Opname": ["hitung fisik", "stock count", "blind count"],
  "Supplier Returns": ["supplier return", "retur supplier", "retur barang", "replacement", "barang pengganti"],
  "Stock Adjustment": ["koreksi stok", "penyesuaian stok", "stok rusak"],
  "AP: receiving sampai pembayaran": ["accounts payable", "ap", "utang", "hutang", "tagihan supplier"],
  "Supplier invoice dan pajak": ["invoice supplier", "supplier invoice", "ppn", "faktur pajak"],
  Payment: ["pembayaran", "bayar invoice", "payment voucher", "pembayaran supplier"],
  "AR, cashier, dan petty cash": ["accounts receivable", "ar", "piutang", "invoice pelanggan", "customer invoice"],
  "Journal Entry manual": ["jurnal", "buat jurnal", "create journal"],
  "Bulk import journal": ["import jurnal", "impor jurnal", "upload jurnal", "journal import"],
  "Accounting period dan tanggal": ["periode akuntansi", "backdate", "tanggal terkunci"],
  "Fixed assets dan amortization": ["aset tetap", "fixed asset", "amortisasi"],
  "Depresiasi, amortisasi, transfer, disposal": ["penyusutan", "depreciation", "hapus aset"],
  "Trial Balance dan General Ledger": ["tb", "gl", "buku besar", "neraca saldo"],
  "Profit & Loss": ["pnl", "laba rugi"],
  "Balance Sheet / Neraca": ["neraca", "balance sheet"],
  "Budget Input": ["anggaran", "input budget"],
  "Inventory Reports dan Stock Movement Summary": ["valuation", "reorder", "low stock", "stok minimum", "nilai persediaan"],
  "Jika ada masalah": ["menu hilang", "tombol hilang", "menu missing", "button missing", "tidak muncul"],
  "Point of Sales (POS) dan Hotel F&B": ["pos", "kasir", "checkout", "shift", "register", "sales", "outlet operations", "point of sale"],
  "Administration dan POS Settings": ["pos settings", "hak akses", "roles", "roles users", "system settings", "user management"],
  Fiscal: ["fiskal", "spt", "1771", "lampiran 1d", "fiscal coa", "fiscal reconciliation"],
  "Cash & Bank dan Petty Cash": ["cash bank", "cash and bank", "kas kecil", "bank transfer", "transfer bank"],
};

const ignoredWords = new Set("cara bagaimana bisa buat bikin mau saya tolong untuk yang di dari dan ke dengan atau ini itu app aplikasi hmm connect how do i is to the a can you me what where does it create make on in use help".split(" "));

function normalize(text: string) {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
}

function plainText(markdown: string) {
  return markdown
    .replace(/^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/gm, "")
    .replace(/^\|(.+)\|$/gm, (_, row: string) => row.split("|").map((cell) => cell.trim()).join(" · "))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*(?:```|~~~)\w*\s*$/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*|\x60/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const manualTopics: ManualTopic[] = documents.flatMap((document) => {
  const chapter = document.match(/^# (.+)$/m)?.[1] ?? "Panduan pengguna";
  return document.split(/^#{2,6}\s+/m).slice(1).flatMap((section) => {
    const newline = section.indexOf("\n");
    const title = section.slice(0, newline).trim();
    const answer = plainText(section.slice(newline + 1));
    return title && answer ? [{ title, chapter, answer }] : [];
  });
});

const searchIndex = manualTopics.map((topic) => ({
  topic,
  title: normalize(topic.title),
  aliases: aliases[topic.title] ?? [],
  body: new Set(normalize(topic.answer).split(" ")),
}));

export function findManualTopic(question: string): ManualTopic | undefined {
  const query = normalize(question);
  const words = [...new Set(query.split(" ").filter((word) => word && !ignoredWords.has(word)))];
  if (!words.length) return undefined;

  const exact = searchIndex.find((entry) => entry.title === query);
  if (exact) return exact.topic;

  const phrase = ` ${query} `;
  const contains = (value: string) => phrase.includes(` ${value} `);
  const ranked = searchIndex.map((entry) => {
    const exactTitle = contains(entry.title) ? 15 : 0;
    const alias = Math.max(0, ...entry.aliases
      .filter(contains)
      .map((term) => term.split(" ").length * 6));
    const titleWords = new Set(entry.title.split(" "));
    const titleMatches = words.filter((word) => titleWords.has(word)).length;
    const bodyMatches = words.filter((word) => entry.body.has(word)).length;
    const enoughBodyWords = words.length > 1 && bodyMatches >= Math.max(2, Math.ceil(words.length * 0.6));
    if (!exactTitle && !alias && !titleMatches && !enoughBodyWords) return { topic: entry.topic, score: 0 };
    return { topic: entry.topic, score: exactTitle + alias + titleMatches * 4 + bodyMatches };
  });
  ranked.sort((a, b) => b.score - a.score);
  return ranked[0]?.score ? ranked[0].topic : undefined;
}
