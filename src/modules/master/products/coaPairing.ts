export type PairAccount = {
  id: number;
  account_code: string;
  account_name: string;
};

// Words that describe the posting role rather than the category.
const STOPWORDS = new Set([
  "BEBAN", "POKOK", "BIAYA", "INV", "INVENTORY", "PERSEDIAAN", "PERSEDIAN",
  "STOCK", "COST", "OF", "GOODS", "SOLD", "ACCOUNT", "EXPENSE", "ASSET",
  "DAN", "AND", "THE", "A", "AN",
]);

// Generic buckets do not identify a category and must never win a pairing.
const GENERIC = new Set([
  "LAINNYA", "LAIN", "OTHER", "OTHERS", "MISC", "MISCELLANEOUS",
  "LANGSUNG", "DIRECT", "UMUM", "GENERAL",
]);

export function categoryTokens(name?: string | null): Set<string> {
  const words = String(name ?? "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/);
  return new Set(words.filter((word) => word && !STOPWORDS.has(word) && !GENERIC.has(word)));
}

/**
 * Find the account in `candidates` that shares the category named by `source`.
 * Mirrors the backend pairing: Beban Pokok Makanan -> Inv Makanan.
 */
export function pairedAccount<T extends PairAccount>(
  source: PairAccount | undefined | null,
  candidates: T[],
): T | undefined {
  const sourceTokens = categoryTokens(source?.account_name);
  if (!sourceTokens.size) return undefined;
  let best: T | undefined;
  let bestScore = 0;
  for (const candidate of candidates) {
    const targetTokens = categoryTokens(candidate.account_name);
    if (!targetTokens.size) continue;
    let shared = 0;
    for (const token of targetTokens) if (sourceTokens.has(token)) shared += 1;
    if (!shared) continue;
    const score = Math.round((shared * 100) / targetTokens.size);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}
