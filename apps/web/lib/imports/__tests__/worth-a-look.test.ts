// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ReviewRow } from "../types";
import { findBalanceJumps, findQuietSpells, findWorthALook } from "../worth-a-look";

const row = (index: number, extra: Partial<ReviewRow> = {}): ReviewRow => ({
  index, date: `2026-03-${String(1 + (index % 28)).padStart(2, "0")}`, description: `Shop ${"abcdefghijklmnopqrstuvwxyz"[index % 26]}`,
  amountCents: -1000 - index, category: "Food", categoryConfident: true, state: "new", include: true, ...extra,
});

/** Rows in date order with a correct running balance. */
const ledger = (count: number) => {
  let balanceCents = 500_000;
  return Array.from({ length: count }, (_, i) => {
    const next = row(i, { date: `2026-03-${String(1 + Math.floor((i * 27) / count)).padStart(2, "0")}` });
    balanceCents += next.amountCents;
    return { ...next, balanceCents };
  });
};

describe("findBalanceJumps", () => {
  it("finds nothing in a complete file, in either order or shuffled within a day", () => {
    const rows = ledger(100);
    const shuffled = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.description.localeCompare(b.description));
    for (const order of [rows, [...rows].reverse(), shuffled]) expect(findBalanceJumps(order)).toEqual([]);
  });

  it("names the row after a missing one, and how much is missing", () => {
    const rows = ledger(100);
    const without = rows.filter((_, i) => i !== 40);
    for (const order of [without, [...without].reverse()]) {
      expect(findBalanceJumps(order)).toEqual([{ row: rows[41], cents: rows[40].amountCents }]);
    }
  });

  it("stays quiet when the column is not a running balance", () => {
    expect(findBalanceJumps(ledger(50).map((item) => ({ ...item, balanceCents: 0 })))).toEqual([]);
    expect(findBalanceJumps(ledger(50).map(({ balanceCents: _, ...item }) => item))).toEqual([]);
  });
});

describe("findQuietSpells", () => {
  it("reports a long gap, but not one that is normal for the account", () => {
    const daily = Array.from({ length: 20 }, (_, i) => row(i));
    expect(findQuietSpells([...daily, row(20, { date: "2026-05-01" })]))
      .toEqual([{ from: "2026-03-20", to: "2026-05-01", days: 42 }]);
    const monthly = Array.from({ length: 9 }, (_, i) => row(i, { date: `2026-0${i + 1}-15` }));
    expect(findQuietSpells(monthly)).toEqual([]);
  });
});

describe("findWorthALook", () => {
  it("finds nothing in an ordinary file", () => {
    expect(findWorthALook(ledger(60))).toEqual({ jumps: [], quiet: [], repeats: [], large: [], uncategorised: [] });
  });

  it("keeps repeats together, and leaves out zero amounts and ones already saved", () => {
    const twin = { date: "2026-03-09", description: "QANTAS", amountCents: 18500 };
    const zero = { date: "2026-03-09", description: "Fee note", amountCents: 0 };
    const known = { date: "2026-03-10", description: "Cafe", amountCents: -400, state: "duplicate" as const, include: false };
    const rows = [row(0, twin), row(1), row(2, zero), row(3, zero), row(4, twin), row(5, known), row(6, known)];
    expect(findWorthALook(rows).repeats.map((item) => item.index)).toEqual([0, 4]);
  });

  it("points out a one-off large amount but not a regular one", () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i));
    const rent = [60, 61, 62].map((i) => row(i, { description: `Rent ${i}`, amountCents: -200_000 }));
    const sofa = row(63, { description: "Sofa", amountCents: -300_000 });
    expect(findWorthALook([...rows, ...rent, sofa]).large).toEqual([sofa]);
  });

  it("groups uncategorised rows by shop, whatever the receipt number", () => {
    const none = { category: "Uncategorised" };
    const { uncategorised } = findWorthALook([
      row(0, { ...none, description: "Kiosk" }),
      row(1, { ...none, description: "UBER *TRIP 8812" }),
      row(2, { ...none, description: "UBER *TRIP 9A41" }),
      row(3, { ...none, description: "UBER *TRIP 7", amountCents: 900 }),
      row(4, { ...none, description: "UBER *TRIP 1", include: false }),
    ]);
    expect(uncategorised.map((shop) => shop.rows.map((item) => item.index))).toEqual([[1, 2], [0], [3]]);
  });
});
