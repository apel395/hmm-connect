type CostLine = { id: string; sourceLine?: number; quantity: string; cost: string };
type SourceLine = {
  page: number;
  row_number?: number | null;
  printed_line_dpp?: string | null;
  quantities: readonly unknown[];
};

function scaled(value: string | null | undefined, places: number): bigint | null {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(value?.trim() ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > places) return null;
  return BigInt(match[1] + fraction.padEnd(places, "0"));
}

function roundedRatio(value: bigint, divisor: bigint): bigint {
  return (2n * value + divisor) / (2n * divisor);
}

function fromScaled(value: bigint, places: number): string {
  const digits = value.toString().padStart(places + 1, "0");
  return digits.slice(0, -places) + ("." + digits.slice(-places)).replace(/\.?0+$/, "");
}

export function photoLineDpp(quantity: string, cost: string): bigint | null {
  const qty = scaled(quantity, 2);
  const price = scaled(cost, 4);
  return qty && price ? roundedRatio(qty * price, 10_000n) : null;
}

function suggestedUnitCost(quantity: string, printedDpp: bigint): string | null {
  const qty = scaled(quantity, 2);
  if (!qty) return null;
  // Prefer a normal two-decimal unit cost when it reconciles the printed DPP.
  for (const places of [2, 4]) {
    const price = roundedRatio(printedDpp * 10n ** BigInt(places), qty);
    const value = fromScaled(price, places);
    if (price < 10n ** BigInt(14 + places) && photoLineDpp(quantity, value) === printedDpp) return value;
  }
  return null;
}

export function findPhotoCostDifferences<T extends CostLine>(lines: readonly T[], sources: readonly SourceLine[]) {
  const bySource = new Map<number, T[]>();
  for (const line of lines) {
    if (line.sourceLine === undefined) continue;
    const group = bySource.get(line.sourceLine) ?? [];
    group.push(line);
    bySource.set(line.sourceLine, group);
  }

  const differences = [...bySource].flatMap(([sourceIndex, rows]) => {
    const source = sources[sourceIndex];
    if (!source) return [];
    const printed = scaled(source.printed_line_dpp, 2);
    const amounts = rows.map(row => photoLineDpp(row.quantity, row.cost));
    const calculated = amounts.every(amount => amount !== null)
      ? amounts.reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n) : null;
    if (calculated !== null && (printed === null || printed === calculated)) return [];
    const singleLine = source.quantities.length <= 1 && rows.length === 1;
    const suggested = singleLine && printed && printed > 0n ? suggestedUnitCost(rows[0].quantity, printed) : null;
    return [{ sourceIndex, source, rows, printed, calculated, singleLine, suggested }];
  });
  const byIndex = new Map(differences.map(entry => [entry.sourceIndex, entry]));
  const swapCandidates = differences.flatMap(first => {
    const second = byIndex.get(first.sourceIndex + 1);
    if (!second || !first.singleLine || !second.singleLine || first.source.page !== second.source.page) return [];
    const firstNumber = first.source.row_number;
    const secondNumber = second.source.row_number;
    if (firstNumber != null && secondNumber != null && secondNumber !== firstNumber + 1) return [];
    const [a] = first.rows;
    const [b] = second.rows;
    if (!first.printed || !second.printed || first.calculated === null || second.calculated === null
        || photoLineDpp(a.quantity, b.cost) !== first.printed
        || photoLineDpp(b.quantity, a.cost) !== second.printed) return [];
    return [{ first, second }];
  });
  const candidateCounts = new Map<number, number>();
  for (const { first, second } of swapCandidates) {
    for (const { sourceIndex } of [first, second]) {
      candidateCounts.set(sourceIndex, (candidateCounts.get(sourceIndex) ?? 0) + 1);
    }
  }
  const swaps = new Map(swapCandidates
    .filter(({ first, second }) => candidateCounts.get(first.sourceIndex) === 1 && candidateCounts.get(second.sourceIndex) === 1)
    .map(({ first, second }) => [first.sourceIndex, second]));
  const swappedSecondRows = new Set([...swaps.values()].map(entry => entry.sourceIndex));

  return differences.filter(entry => !swappedSecondRows.has(entry.sourceIndex))
    .map(entry => ({ ...entry, swapWith: swaps.get(entry.sourceIndex) }));
}
