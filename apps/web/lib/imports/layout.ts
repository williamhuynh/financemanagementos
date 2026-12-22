import { createHash } from "node:crypto";
import { MAX_DESCRIPTION, normaliseText } from "./duplicates";
import type { Table } from "./table";
import type { BalanceCheck, ColumnMapping, ColumnType, ParsedRow } from "./types";
import { parseCents, parseIsoDate } from "./values";

/** Header patterns in priority order; the first unused header that matches wins. */
const HEADER_RULES: [ColumnType, RegExp[]][] = [
  ["date", [/^(transaction |trans |posted |posting |effective |value )?date$/, /\bdate\b/]],
  ["description", [/\bdescription\b/, /\b(narration|narrative|details|particulars|memo)\b/, /\b(merchant|payee)\b/, /\breference\b/]],
  ["debit", [/^debits?( amount)?$/, /\b(withdrawals?|money out|paid out)\b/]],
  ["credit", [/^credits?( amount)?$/, /\b(deposits?|money in|paid in)\b/]],
  ["amount", [/^(transaction |net )?amount\b/, /\bamount\b/]],
  ["balance", [/\bbalance\b/]],
  ["account", [/\baccount (number|no|name)\b/, /^account$/]],
  ["category", [/^category$/]],
  ["currency", [/^currency$/]],
];

/** Identify a file format, so a mapping can be reused. Two accounts can share one. */
export function layoutFingerprint(table: Table): string {
  const shape = table.hasHeader
    ? table.headers.map(normaliseText)
    // Generated names are the same for every bank, so use the type of each column.
    : table.headers.map((_, column) => columnKind(table.rows.slice(0, 20).map((row) => row[column] ?? "")));
  return createHash("sha256").update(JSON.stringify([table.hasHeader, shape])).digest("hex");
}

function columnKind(cells: string[]): "empty" | "date" | "amount" | "text" {
  const filled = cells.filter(Boolean);
  if (filled.length === 0) return "empty";
  const share = (test: (cell: string) => boolean) => filled.filter(test).length / filled.length;
  if (share((cell) => parseIsoDate(cell) !== null) >= 0.8) return "date";
  if (share((cell) => parseCents(cell) !== null) >= 0.8) return "amount";
  return "text";
}

export function isUsableMapping({ columns }: ColumnMapping): boolean {
  const types = new Set(Object.values(columns));
  return types.has("date") && types.has("description") &&
    (types.has("amount") || types.has("debit") || types.has("credit"));
}

/** Work out the columns without AI, or return null. */
export function inferMapping(table: Table): ColumnMapping | null {
  return table.hasHeader ? inferFromHeaders(table) : inferFromValues(table);
}

function inferFromHeaders(table: Table): ColumnMapping | null {
  const columns: Record<string, ColumnType> = Object.fromEntries(table.headers.map((h) => [h, "ignore"]));
  for (const [type, patterns] of HEADER_RULES) {
    for (const pattern of patterns) {
      const header = table.headers.find((h) => columns[h] === "ignore" && pattern.test(normaliseText(h)));
      if (header) {
        columns[header] = type;
        break;
      }
    }
  }
  return withDetectedSign(table, { columns, invertAmount: false });
}

function inferFromValues(table: Table): ColumnMapping | null {
  const kinds = table.headers.map((header, column) => ({
    header,
    column,
    kind: columnKind(table.rows.map((row) => row[column] ?? "")),
  }));
  const date = kinds.find(({ kind }) => kind === "date");
  const textLength = (column: number) => table.rows.reduce((sum, row) => sum + (row[column]?.length ?? 0), 0);
  const description = kinds
    .filter(({ kind }) => kind === "text")
    .sort((a, b) => textLength(b.column) - textLength(a.column))[0];
  const numbers = kinds.filter(({ kind }) => kind === "amount");
  if (!date || !description || numbers.length === 0) return null;

  const mapping = (amount: string, balance?: string): ColumnMapping => ({
    columns: Object.fromEntries(table.headers.map((h): [string, ColumnType] => [
      h,
      h === date.header ? "date"
        : h === description.header ? "description"
        : h === amount ? "amount"
        : h === balance ? "balance"
        : "ignore",
    ])),
    invertAmount: false,
  });
  if (numbers.length === 1) return mapping(numbers[0].header);

  // Several number columns: accept only a pair where one is the running balance of the other.
  for (const amount of numbers) {
    for (const balance of numbers) {
      if (amount === balance) continue;
      const candidate = withDetectedSign(table, mapping(amount.header, balance.header));
      if (candidate && checkRunningBalance(buildRows(table, candidate)) === "ok") return candidate;
    }
  }
  return null;
}

/** Use the running balance, when there is one, to settle which way amounts point. */
export function withDetectedSign(table: Table, mapping: ColumnMapping): ColumnMapping | null {
  if (!isUsableMapping(mapping)) return null;
  if (checkRunningBalance(buildRows(table, mapping)) === "mismatch") {
    const inverted = { ...mapping, invertAmount: !mapping.invertAmount };
    if (checkRunningBalance(buildRows(table, inverted)) === "ok") return inverted;
  }
  return mapping;
}

/** Turn every table row into a parsed row. Unreadable rows are kept and marked, not dropped. */
export function buildRows(table: Table, mapping: ColumnMapping): ParsedRow[] {
  const columnOf = (type: ColumnType) => table.headers.findIndex((h) => mapping.columns[h] === type);
  const at = {
    date: columnOf("date"), description: columnOf("description"), amount: columnOf("amount"),
    debit: columnOf("debit"), credit: columnOf("credit"), balance: columnOf("balance"),
    category: columnOf("category"), currency: columnOf("currency"),
  };

  return table.rows.flatMap((cells, index): ParsedRow[] => {
    const cell = (column: number) => (column === -1 ? "" : cells[column] ?? "");
    const amountCells = [cell(at.amount), cell(at.debit), cell(at.credit)];
    // Section titles and blank separators hold neither a date nor an amount.
    if (!cell(at.date) && !amountCells.some(Boolean)) return [];

    const date = parseIsoDate(cell(at.date));
    const amount = readAmount(amountCells, mapping.invertAmount);
    return [{
      index,
      date: date ?? cell(at.date),
      description: cell(at.description).slice(0, MAX_DESCRIPTION),
      amountCents: amount ?? 0,
      balanceCents: parseCents(cell(at.balance)),
      ...(cell(at.currency) ? { currency: cell(at.currency).slice(0, 8).toUpperCase() } : {}),
      category: cell(at.category),
      categoryConfident: false,
      ...(date === null ? { invalid: "Date not recognised" }
        : amount === null ? { invalid: "Amount not recognised" }
        : {}),
    }];
  });
}

function readAmount([single, debit, credit]: string[], invert: boolean): number | null {
  if (single) {
    const cents = parseCents(single);
    return cents === null || cents === 0 ? cents : invert ? -cents : cents;
  }
  if ((debit && parseCents(debit) === null) || (credit && parseCents(credit) === null)) return null;
  const out = debit ? Math.abs(parseCents(debit) ?? 0) : 0;
  const into = credit ? Math.abs(parseCents(credit) ?? 0) : 0;
  // Banks differ on whether debits are written as negatives, so the column decides the sign.
  return debit || credit ? into - out : null;
}

/**
 * Check each balance follows from the one before it, oldest or newest first.
 * A few breaks are normal, as same-day rows may be listed out of order.
 */
export function checkRunningBalance(rows: ParsedRow[]): BalanceCheck {
  const usable = rows.filter((row) => !row.invalid && typeof row.balanceCents === "number");
  if (usable.length < 3 || usable.length < rows.length * 0.8) return "unavailable";
  let oldestFirst = 0;
  let newestFirst = 0;
  for (let i = 1; i < usable.length; i += 1) {
    const step = usable[i].balanceCents! - usable[i - 1].balanceCents!;
    if (step === usable[i].amountCents) oldestFirst += 1;
    if (-step === usable[i - 1].amountCents) newestFirst += 1;
  }
  return Math.max(oldestFirst, newestFirst) / (usable.length - 1) >= 0.8 ? "ok" : "mismatch";
}

/** Mostly positive amounts with nothing to check them against, as in some card exports. */
export function isSignUnclear(rows: ParsedRow[], mapping: ColumnMapping): boolean {
  if (!Object.values(mapping.columns).includes("amount")) return false;
  if (checkRunningBalance(rows) === "ok") return false;
  const amounts = rows.filter((row) => !row.invalid && row.amountCents !== 0);
  return amounts.length > 0 && amounts.filter((row) => row.amountCents > 0).length / amounts.length > 0.6;
}
