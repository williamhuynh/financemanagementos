import { createHash } from "node:crypto";
import { markDuplicates } from "./duplicates";
import { dateRange } from "./process-file";
import { loadAssets, reviewScreenshots, type ReviewScreenshot } from "./balances";
import { loadDraftContents, loadStored, type Draft, type DraftContext, type DraftFile } from "./store";
import type { ReviewRow } from "./types";

export type ReviewFile = Omit<DraftFile, "rows" | "hints" | "fingerprint"> & { rows: ReviewRow[] };

export type Review = {
  draft: Draft;
  files: ReviewFile[];
  screenshots: ReviewScreenshot[];
  /** Assets a balance can be saved to. */
  assets: { id: string; name: string; currency: string }[];
  /** Number of transactions that saving would add. */
  saveCount: number;
  /** Number of asset values that saving would add. */
  balanceCount: number;
  /** Identifies exactly what is on screen, so nothing else can be saved by mistake. */
  approval: string;
};

export async function reviewDraft(ctx: DraftContext, draft: Draft) {
  const { files, screenshots } = await loadDraftContents(ctx, draft.id);
  const range = dateRange(files.flatMap((file) => file.rows));
  // Rows this draft has already written must not count as duplicates of themselves.
  const ownImports = new Set(files.map((file) => file.id));
  const [stored, assets] = await Promise.all([
    range ? loadStored(ctx, ...range, ownImports) : [],
    loadAssets(ctx, draft.id),
  ]);
  const shots = reviewScreenshots(screenshots, assets);
  const balances = shots.flatMap((shot) => shot.balances.filter((balance) => balance.include).map((balance) => ({ shot, balance })));

  const marked = markDuplicates(stored, files.map((file) => ({
    // Until its account is known, a file is compared with nothing else.
    account: file.account || `unassigned ${file.id}`,
    rows: file.rows,
  })));
  const reviewed = files.map((file, i) => ({ ...file, rows: marked[i].rows }));

  const approved: unknown[] = reviewed.flatMap((file): unknown[] => [
    [file.id, file.account, file.owner],
    ...file.rows.filter((row) => row.include).map((row) => [row.index, row.date, row.amountCents, row.category]),
  ]);
  approved.push(...balances.map(({ shot, balance }) =>
    [shot.id, balance.index, balance.assetId, balance.valueCents, balance.currency, balance.date]));
  const review: Review = {
    draft,
    screenshots: shots,
    assets: assets.map(({ id, name, currency }) => ({ id, name, currency })),
    balanceCount: balances.length,
    files: reviewed.map(({ hints: _hints, fingerprint: _fingerprint, ...file }) => file),
    saveCount: reviewed.reduce((sum, file) => sum + file.rows.filter((row) => row.include).length, 0),
    approval: createHash("sha256").update(JSON.stringify(approved)).digest("hex"),
  };
  return { review, files: reviewed, assets };
}
