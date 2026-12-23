import { Query } from "node-appwrite";
import { COLLECTIONS } from "../collection-names";
import { deleteBalances, prepareBalances, rememberBalances } from "./balances";
import { deleteImport } from "./delete-import";
import { reviewDraft } from "./review";
import {
  clearDraft, isAppwriteError, rememberFile, setDraftStatus,
  type Draft, type DraftContext, type DraftFile,
} from "./store";
import type { Report } from "./progress";
import { UNCATEGORISED, type ReviewRow } from "./types";
import { centsToAmount } from "./values";

const BATCH_SIZE = 25;

export type Progress = { done: boolean; saved: number; balances: number };
export type CommitResult = Progress | { conflict: string };

/** Create a document, treating "already exists" as success so a retry is safe. */
async function createOnce(ctx: DraftContext, collection: string, id: string, data: Record<string, unknown>) {
  try {
    await ctx.databases.createDocument(ctx.config.databaseId, collection, id, data);
  } catch (error) {
    if (!isAppwriteError(error, 409)) throw error;
  }
}

/** IDs come from the draft, so the same row can only ever be written once. */
const transactionId = (file: DraftFile, row: ReviewRow) => `${file.id}_${row.index}`;

/**
 * Save an approved draft. Stops at `deadline` with `done: false`; calling again
 * carries on where it left off.
 */
export async function commitDraft(
  ctx: DraftContext, draft: Draft, approval: string, currency: string, deadline: number,
  report: Report = () => {}
): Promise<CommitResult> {
  const { review, files, assets } = await reviewDraft(ctx, draft);
  const progress = { saved: review.saveCount, balances: review.balanceCount };
  if (draft.status === "open") {
    if ([...files, ...review.screenshots].some((file) => file.questions.length > 0)) return { conflict: "Answer the open questions first." };
    if (review.saveCount + review.balanceCount === 0) return { conflict: "There is nothing new to save." };
    if (review.approval !== approval) return { conflict: "Something changed since you reviewed this. Check it again." };
  }
  // Exchange rates can be unavailable, so get them before anything is saved.
  let balances;
  try {
    balances = await prepareBalances(ctx, draft.id, review.screenshots, assets, currency);
  } catch (error) {
    console.error("Exchange rate failed:", error instanceof Error ? error.message : "unknown error");
    return { conflict: "Exchange rates are unavailable right now. Try again in a few minutes." };
  }
  if (draft.status === "open") await setDraftStatus(ctx, draft.id, "committing");

  let saved = 0;
  const reportSaved = (more: number) => {
    saved += more;
    report({ step: "saving", done: saved, total: review.saveCount });
  };
  reportSaved(0);

  for (const file of files) {
    const rows = file.rows.filter((row) => row.include);
    if (rows.length === 0) continue;
    await createOnce(ctx, COLLECTIONS.IMPORTS, file.id, {
      workspace_id: ctx.workspaceId,
      draft_id: draft.id,
      source_name: file.fileType === "pdf" ? "PDF" : file.fileType === "xlsx" ? "Excel" : "CSV",
      source_account: file.account,
      source_owner: file.owner,
      file_name: file.fileName,
      row_count: rows.length,
      status: "pending",
      uploaded_at: new Date().toISOString(),
    });

    const written = await listWrittenIds(ctx, file.id);
    const missing = rows.filter((row) => !written.has(transactionId(file, row)));
    reportSaved(rows.length - missing.length);
    for (let start = 0; start < missing.length; start += BATCH_SIZE) {
      if (Date.now() > deadline) return { done: false, ...progress };
      const batch = missing.slice(start, start + BATCH_SIZE);
      await Promise.all(batch.map((row) =>
        createOnce(ctx, COLLECTIONS.TRANSACTIONS, transactionId(file, row), toTransaction(ctx, file, row, currency))
      ));
      reportSaved(batch.length);
    }
    await ctx.databases.updateDocument(ctx.config.databaseId, COLLECTIONS.IMPORTS, file.id, { status: "imported" });
  }

  report({ step: "finishing" });
  for (const { id, data } of balances) await createOnce(ctx, COLLECTIONS.ASSET_VALUES, id, data);

  try {
    for (const file of files) await rememberFile(ctx, file);
    await rememberBalances(ctx, review.screenshots);
  } catch (error) {
    // What was saved is safe; at worst the user is asked again next time.
    console.error("Import memory not saved:", error instanceof Error ? error.message : "unknown error");
  }
  await setDraftStatus(ctx, draft.id, "committed");
  // The saved records now hold this data, so do not keep a second copy.
  await clearDraft(ctx, draft.id);
  return { done: true, ...progress };
}

async function listWrittenIds(ctx: DraftContext, importId: string) {
  const ids = new Set<string>();
  let cursor: string | undefined;
  while (true) {
    const { documents } = await ctx.databases.listDocuments(ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, [
      Query.equal("workspace_id", ctx.workspaceId), Query.equal("import_id", importId), Query.limit(500),
      ...(cursor ? [Query.cursorAfter(cursor)] : []),
    ]);
    documents.forEach((doc: { $id: string }) => ids.add(doc.$id));
    if (documents.length < 500) return ids;
    cursor = documents[documents.length - 1].$id;
  }
}

function toTransaction(ctx: DraftContext, file: DraftFile, row: ReviewRow, currency: string) {
  return {
    workspace_id: ctx.workspaceId,
    import_id: file.id,
    date: row.date,
    description: row.description,
    amount: centsToAmount(row.amountCents),
    currency: row.currency || currency,
    account_name: file.account,
    source_account: file.account,
    source_owner: file.owner,
    category_name: row.category,
    direction: row.amountCents < 0 ? "debit" : "credit",
    notes: "",
    is_transfer: row.category === "Transfer",
    needs_review: row.category === UNCATEGORISED,
  };
}

/** Remove everything a draft saved. Call again while `done` is false. */
export async function undoDraft(ctx: DraftContext, draft: Draft, deadline: number): Promise<{ done: boolean }> {
  while (true) {
    const { documents } = await ctx.databases.listDocuments(ctx.config.databaseId, COLLECTIONS.IMPORTS, [
      Query.equal("workspace_id", ctx.workspaceId), Query.equal("draft_id", draft.id), Query.limit(25),
    ]);
    if (documents.length === 0) break;
    for (const doc of documents) {
      const finished = await deleteImport(ctx.databases, ctx.config.databaseId, ctx.workspaceId, doc.$id, { deadline });
      if (!finished) return { done: false };
    }
  }
  await deleteBalances(ctx, draft.id);
  await clearDraft(ctx, draft.id);
  await setDraftStatus(ctx, draft.id, "undone");
  return { done: true };
}
