import type { ParsedRow, ReviewRow } from "./types";

type Comparable = Pick<ParsedRow, "date" | "description" | "amountCents">;
export type SourceRows<T extends Comparable = Comparable> = { account: string; rows: T[] };

/** The transactions collection stores at most this many description characters. */
export const MAX_DESCRIPTION = 200;

export function normaliseText(value: string): string {
  return value.slice(0, MAX_DESCRIPTION).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const looseKey = (account: string, row: Comparable) =>
  JSON.stringify([normaliseText(account), row.date, row.amountCents]);
const exactKey = (account: string, row: Comparable) =>
  JSON.stringify([normaliseText(account), row.date, row.amountCents, normaliseText(row.description)]);

const add = (map: Map<string, number>, key: string, by = 1) => map.set(key, (map.get(key) ?? 0) + by);

/**
 * Mark which rows are already known.
 *
 * Compares counts rather than presence: two identical coffees on one day are
 * both real, so if one is saved, one is still new. Across overlapping files the
 * highest count in any single source wins, so the same rows never add up.
 */
export function markDuplicates(existing: SourceRows[], files: SourceRows<ParsedRow>[]): SourceRows<ReviewRow>[] {
  const seenExact = new Map<string, number>();
  const seenLoose = new Map<string, number>();
  for (const source of existing) {
    for (const row of source.rows) {
      add(seenExact, exactKey(source.account, row));
      add(seenLoose, looseKey(source.account, row));
    }
  }

  return files.map(({ account, rows }) => {
    const valid = rows.filter((row) => !row.invalid);

    // Known rows matched exactly by this file cannot also explain a different row.
    const spareLoose = new Map(seenLoose);
    const explained = new Map<string, number>();
    for (const row of valid) {
      const key = exactKey(account, row);
      if ((explained.get(key) ?? 0) < (seenExact.get(key) ?? 0)) {
        add(explained, key);
        add(spareLoose, looseKey(account, row), -1);
      }
    }

    const used = new Map<string, number>();
    const added: ParsedRow[] = [];
    const reviewed = rows.map((row): ReviewRow => {
      if (row.invalid) return { ...row, state: "invalid", include: false };

      const key = exactKey(account, row);
      add(used, key);
      if ((used.get(key) ?? 0) <= (seenExact.get(key) ?? 0)) {
        return { ...row, state: "duplicate", include: row.includeOverride ?? false };
      }

      added.push(row);
      const loose = looseKey(account, row);
      if ((spareLoose.get(loose) ?? 0) > 0) {
        add(spareLoose, loose, -1);
        return { ...row, state: "possible_duplicate", include: row.includeOverride ?? false };
      }
      return { ...row, state: "new", include: row.includeOverride ?? true };
    });

    for (const row of added) {
      add(seenExact, exactKey(account, row));
      add(seenLoose, looseKey(account, row));
    }
    return { account, rows: reviewed };
  });
}
