import type { Review } from "./review";
import type { ReviewRow } from "./types";

export type RowChange = { index: number; include?: boolean; category?: string };
export type RowEdit = { fileId: string; rows: RowChange[] };

/** What saving would write, in a fixed order, so two reviews can be compared. */
export function approvedContent({ files, screenshots }: Pick<Review, "screenshots"> & {
  files: (Pick<Review["files"][number], "id" | "account" | "owner"> & { rows: ReviewRow[] })[];
}): string {
  return JSON.stringify([
    ...files.flatMap((file): unknown[] => [
      [file.id, file.account, file.owner],
      ...file.rows.filter((row) => row.include).map((row) => [row.index, row.date, row.amountCents, row.category]),
    ]),
    ...screenshots.flatMap((shot) => shot.balances.filter((balance) => balance.include).map((balance) =>
      [shot.id, balance.index, balance.assetId, balance.valueCents, balance.currency, balance.date])),
  ]);
}

/** One change per row. Later choices win. */
export function mergeRowChanges(edits: RowEdit[]): RowChange[] {
  const byIndex = new Map<number, RowChange>();
  for (const change of edits.flatMap((edit) => edit.rows)) {
    byIndex.set(change.index, { ...byIndex.get(change.index), ...change });
  }
  return [...byIndex.values()];
}

/**
 * Show row choices without asking the server. Neither kind of choice affects
 * which rows are duplicates, so the result is what the server would send back.
 */
export function applyRowEdits<T extends Pick<Review, "files" | "saveCount">>(review: T, edits: RowEdit[]): T {
  if (edits.length === 0) return review;
  const files = review.files.map((file) => {
    const changes = new Map(
      mergeRowChanges(edits.filter((edit) => edit.fileId === file.id)).map((change) => [change.index, change])
    );
    if (changes.size === 0) return file;
    return {
      ...file,
      rows: file.rows.map((row): ReviewRow => {
        const change = changes.get(row.index);
        if (!change) return row;
        return {
          ...row,
          ...(change.include === undefined ? {} : { includeOverride: change.include, include: !row.invalid && change.include }),
          ...(change.category ? { category: change.category, categoryConfident: true } : {}),
        };
      }),
    };
  });
  return { ...review, files, saveCount: files.reduce((sum, file) => sum + file.rows.filter((row) => row.include).length, 0) };
}
