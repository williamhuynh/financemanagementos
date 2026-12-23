import { describe, it, expect } from "vitest";
import { markDuplicates } from "../imports/duplicates";
import type { ParsedRow } from "../imports/types";

let index = 0;
const row = (description: string, amountCents = -500, extra: Partial<ParsedRow> = {}): ParsedRow => ({
  index: index++, date: "2024-08-01", description, amountCents, category: "", categoryConfident: false, ...extra,
});
const states = (existing: ParsedRow[], ...files: ParsedRow[][]) =>
  markDuplicates([{ account: "Everyday", rows: existing }], files.map((rows) => ({ account: "Everyday", rows })))
    .map((file) => file.rows.map((r) => r.state));

describe("markDuplicates", () => {
  it("skips a saved row, ignoring case and punctuation", () => {
    expect(states([row("COFFEE  SHOP*12")], [row("Coffee Shop 12")])).toEqual([["duplicate"]]);
  });

  it("keeps the second of two identical rows when only one is saved", () => {
    expect(states([row("Coffee")], [row("Coffee"), row("Coffee")])).toEqual([["duplicate", "new"]]);
  });

  it("keeps identical rows when none are saved", () => {
    expect(states([], [row("Coffee"), row("Coffee")])).toEqual([["new", "new"]]);
  });

  it("counts overlapping files once", () => {
    const pair = () => [row("Coffee"), row("Coffee")];
    expect(states([], pair(), pair())).toEqual([["new", "new"], ["duplicate", "duplicate"]]);
  });

  it("uses the highest count across overlapping files", () => {
    expect(states([], [row("Coffee")], [row("Coffee"), row("Coffee")])).toEqual([["new"], ["duplicate", "new"]]);
  });

  it("flags the same date and amount with different wording", () => {
    expect(states([row("WOOLWORTHS 123")], [row("Card purchase Woolworths")])).toEqual([["possible_duplicate"]]);
  });

  it("does not flag a row whose lookalike is already matched exactly", () => {
    const people = () => [row("From Ann", 1000), row("From Bob", 1000)];
    expect(states(people(), [...people(), row("From Cat", 1000)])).toEqual([["duplicate", "duplicate", "new"]]);
  });

  it("treats different accounts separately", () => {
    const [file] = markDuplicates([{ account: "Savings", rows: [row("Transfer")] }], [{ account: "Everyday", rows: [row("Transfer")] }]);
    expect(file.rows[0].state).toBe("new");
  });

  it("follows the user's choice but never includes an unreadable row", () => {
    const [file] = markDuplicates([{ account: "Everyday", rows: [row("Coffee")] }], [{
      account: "Everyday",
      rows: [
        row("Coffee", -500, { includeOverride: true }),
        row("Lunch", -900, { includeOverride: false }),
        row("Bad", 0, { invalid: "Amount not recognised", includeOverride: true }),
      ],
    }]);
    expect(file.rows.map((r) => r.include)).toEqual([true, false, false]);
  });
});
