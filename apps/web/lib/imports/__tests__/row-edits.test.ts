import { describe, expect, it } from "vitest";
import { markDuplicates } from "../duplicates";
import type { Review, ReviewFile } from "../review";
import { applyRowEdits, approvedContent, mergeRowChanges } from "../row-edits";
import type { ParsedRow } from "../types";

const parsed: ParsedRow[] = [
  { index: 0, date: "2026-01-01", description: "Saved already", amountCents: -500, category: "Food", categoryConfident: true },
  { index: 1, date: "2026-01-02", description: "Train", amountCents: -400, category: "Uncategorised", categoryConfident: false },
  { index: 2, date: "", description: "Broken", amountCents: 0, category: "Uncategorised", categoryConfident: false, invalid: "No date" },
];
const existing = [{ account: "Spend", rows: [parsed[0]] }];
const review = (rows: ParsedRow[]) => {
  const files = [{ id: "f1", account: "Spend", owner: "Joint", rows: markDuplicates(existing, [{ account: "Spend", rows }])[0].rows } as ReviewFile];
  return { files, screenshots: [] as Review["screenshots"], saveCount: files[0].rows.filter((row) => row.include).length };
};

describe("row edits", () => {
  it("shows exactly what the server would send back", () => {
    const edited = applyRowEdits(review(parsed), [{ fileId: "f1", rows: [
      { index: 0, include: true }, { index: 1, category: "Transport" }, { index: 2, include: true },
    ] }]);
    const fromServer = review([
      { ...parsed[0], includeOverride: true },
      { ...parsed[1], category: "Transport", categoryConfident: true },
      { ...parsed[2], includeOverride: true },
    ]);
    expect(edited).toEqual(fromServer);
    expect(edited.saveCount).toBe(2);
    expect(approvedContent(edited)).toBe(approvedContent(fromServer));
    expect(approvedContent(edited)).not.toBe(approvedContent(review(parsed)));
  });

  it("leaves other files alone", () => {
    const before = review(parsed);
    expect(applyRowEdits(before, [{ fileId: "other", rows: [{ index: 1, category: "Food" }] }]).files[0]).toBe(before.files[0]);
  });

  it("keeps the latest choice for each row", () => {
    expect(mergeRowChanges([
      { fileId: "f1", rows: [{ index: 1, category: "Food" }, { index: 2, include: false }] },
      { fileId: "f1", rows: [{ index: 1, include: true }, { index: 1, category: "Transport" }] },
    ])).toEqual([{ index: 1, category: "Transport", include: true }, { index: 2, include: false }]);
  });
});
