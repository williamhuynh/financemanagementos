import { normaliseText } from "./duplicates";
import { UNCATEGORISED, type ReviewRow } from "./types";

export type BalanceJump = { row: ReviewRow; cents: number };
export type QuietSpell = { from: string; to: string; days: number };
export type ShopGroup = { key: string; name: string; rows: ReviewRow[]; cents: number };

export type WorthALook = {
  /** Rows whose balance does not follow from any other row, and by how much. */
  jumps: BalanceJump[];
  quiet: QuietSpell[];
  /** Rows alike in date, amount and wording, kept next to each other. */
  repeats: ReviewRow[];
  large: ReviewRow[];
  /** Rows without a category, one group per shop, biggest group first. */
  uncategorised: ShopGroup[];
};

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export function findWorthALook(rows: ReviewRow[]): WorthALook {
  const valid = rows.filter((row) => !row.invalid);
  const fresh = valid.filter((row) => row.state === "new");
  return {
    jumps: findBalanceJumps(valid),
    quiet: findQuietSpells(valid),
    repeats: findRepeats(valid),
    large: findLarge(valid, fresh),
    uncategorised: groupShops(valid.filter((row) => row.include && row.category === UNCATEGORISED)),
  };
}

/**
 * In a complete file, the balance before each row is the balance after another
 * one, except for the very first. This holds whatever order a bank lists a
 * day's rows in, so only a missing or misread row breaks it.
 */
export function findBalanceJumps(rows: ReviewRow[]): BalanceJump[] {
  if (rows.length < 3 || rows.some((row) => typeof row.balanceCents !== "number")) return [];
  const oldestFirst = rows[0].date <= rows[rows.length - 1].date ? rows : [...rows].reverse();
  const ordered = [...oldestFirst].sort((a, b) => a.date.localeCompare(b.date));

  const count = (values: number[]) => {
    const counts = new Map<number, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
  };
  const before = (row: ReviewRow) => row.balanceCents! - row.amountCents;
  /** Rows whose value is not paired with one on the other side. */
  const unpaired = (valueOf: (row: ReviewRow) => number, other: Map<number, number>) => ordered.filter((row) => {
    const left = other.get(valueOf(row)) ?? 0;
    other.set(valueOf(row), left - 1);
    return left <= 0;
  });
  const starts = unpaired(before, count(ordered.map((row) => row.balanceCents!)));
  const ends = unpaired((row) => row.balanceCents!, count(ordered.map(before)));
  // Many breaks mean the column is not a running balance, not that many rows are wrong.
  if (starts.length - 1 > Math.max(3, rows.length * 0.05)) return [];
  return starts.slice(1).flatMap((row, i) => {
    const cents = before(row) - ends[i].balanceCents!;
    return cents === 0 ? [] : [{ row, cents }];
  });
}

/** Stretches with no transactions that are long for this account. */
export function findQuietSpells(rows: ReviewRow[]): QuietSpell[] {
  const dates = [...new Set(rows.map((row) => row.date))].sort();
  if (dates.length < 5) return [];
  const usual = daysBetween(dates[0], dates[dates.length - 1]) / (dates.length - 1);
  const limit = Math.max(21, usual * 5);
  return dates.slice(1).flatMap((to, i) => {
    const days = daysBetween(dates[i], to);
    return days >= limit ? [{ from: dates[i], to, days }] : [];
  });
}

/** Two identical rows can both be real, so they are shown, not removed. */
function findRepeats(rows: ReviewRow[]): ReviewRow[] {
  const alike = groupBy(
    rows.filter((row) => row.amountCents !== 0),
    (row) => JSON.stringify([row.date, row.amountCents, normaliseText(row.description)])
  );
  return [...alike.values()].filter((group) => group.length > 1 && group.some((row) => row.state === "new")).flat();
}

const LARGE_SHOWN = 10;

/** Amounts far above the usual for this file, leaving out regular ones such as rent or pay. */
function findLarge(valid: ReviewRow[], fresh: ReviewRow[]): ReviewRow[] {
  const shops = groupBy(valid, shopKey);
  return [-1, 1].flatMap((direction) => {
    const sizes = valid.filter((row) => Math.sign(row.amountCents) === direction)
      .map((row) => Math.abs(row.amountCents)).sort((a, b) => a - b);
    if (sizes.length < 20) return [];
    const limit = sizes[Math.floor(sizes.length * 0.9)] * 3;
    return fresh.filter((row) => Math.sign(row.amountCents) === direction
      && Math.abs(row.amountCents) > limit && shops.get(shopKey(row))!.length < 3);
  }).sort((a, b) => Math.abs(b.amountCents) - Math.abs(a.amountCents)).slice(0, LARGE_SHOWN);
}

/** The wording without card, store or receipt numbers, so visits to one shop match. */
function shopKey(row: ReviewRow): string {
  const words = normaliseText(row.description).split(" ").filter((word) => !/\d/.test(word)).join(" ");
  return `${row.amountCents < 0 ? "out" : "in"}|${words || normaliseText(row.description)}`;
}

function groupShops(rows: ReviewRow[]): ShopGroup[] {
  return [...groupBy(rows, shopKey)]
    .map(([key, group]) => ({
      key, name: group[0].description || "No description", rows: group,
      cents: group.reduce((sum, row) => sum + row.amountCents, 0),
    }))
    .sort((a, b) => b.rows.length - a.rows.length || Math.abs(b.cents) - Math.abs(a.cents));
}
