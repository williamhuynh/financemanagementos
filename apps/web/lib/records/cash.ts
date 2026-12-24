import { Query } from "node-appwrite";
import { logChange } from "../audit";
import { COLLECTIONS } from "../collection-names";
import { isAppwriteError, listAll, type Document } from "../imports/store";
import { Problem } from "../problem";
import type { ApiContext } from "../workspace-types";
import { listCategories } from "./categories";

/** Cash notes: what the user jotted or dictated on the Cash page, before it becomes transactions. */

const CASH_ACCOUNT = "Cash";
export type CashItem = { description: string; amount: number; category: string };

export async function getCashNote(ctx: ApiContext, id: string): Promise<Document> {
  const doc = await ctx.databases.getDocument(ctx.config.databaseId, COLLECTIONS.CASH_LOGS, id).catch((error: unknown) => {
    if (isAppwriteError(error, 404)) return null;
    throw error;
  });
  if (doc?.workspace_id !== ctx.workspaceId) throw new Problem("Cash log not found or access denied.", 404);
  return doc;
}

/** Notes not yet turned into transactions, newest first. */
export async function listCashNotes(ctx: ApiContext) {
  const docs = await listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.CASH_LOGS, [Query.equal("workspace_id", ctx.workspaceId)]);
  return docs
    .filter((doc) => doc.status !== "committed")
    .map((doc) => ({ note_id: doc.$id, date: String(doc.date), text: String(doc.text), money_in: Boolean(doc.isIncome) }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Turn notes into cash transactions. A note already done is left alone, so this can be repeated. */
export async function commitCashNotes(ctx: ApiContext, groups: { logId: string; items: CashItem[] }[]) {
  const [notes, categories] = await Promise.all([Promise.all(groups.map(({ logId }) => getCashNote(ctx, logId))), listCategories(ctx)]);
  const incomeNames = new Set(categories.filter(({ group }) => group === "income").map(({ name }) => name.toLowerCase()));
  const { databases, config } = ctx;
  const ids: string[] = [];

  for (const [i, { logId, items }] of groups.entries()) {
    const note = notes[i];
    if (note.status === "committed") continue;
    await Promise.all(items.map(async (item, index) => {
      const income = Boolean(note.isIncome) || incomeNames.has(item.category.toLowerCase());
      // IDs come from the note, so an item can only ever be written once.
      const id = `${logId}_${index}`;
      try {
        await databases.createDocument(config.databaseId, COLLECTIONS.TRANSACTIONS, id, {
          workspace_id: ctx.workspaceId, import_id: "", date: String(note.date),
          description: item.description.slice(0, 200),
          amount: `${income ? "" : "-"}${Math.abs(item.amount).toFixed(2)}`,
          currency: ctx.currency, account_name: CASH_ACCOUNT, source_account: CASH_ACCOUNT, category_name: item.category,
          direction: income ? "credit" : "debit", notes: `From cash log: ${logId}`, is_transfer: false, needs_review: false,
        });
        ids.push(id);
      } catch (error) {
        if (!isAppwriteError(error, 409)) throw error;
      }
    }));
    // Only once every item is saved, so nothing is lost if one fails.
    await databases.updateDocument(config.databaseId, COLLECTIONS.CASH_LOGS, logId, { status: "committed" });
    void logChange(ctx, "commit", "cash_log", logId, `Saved ${items.length} cash transaction(s) from a note`);
  }
  return { transactionIds: ids, notes: groups.length };
}

export async function deleteCashNote(ctx: ApiContext, id: string) {
  const note = await getCashNote(ctx, id);
  await ctx.databases.deleteDocument(ctx.config.databaseId, COLLECTIONS.CASH_LOGS, id);
  void logChange(ctx, "delete", "cash_log", id, `Deleted cash note "${String(note.text).slice(0, 80)}"`);
  return { note_id: id, date: String(note.date), text: String(note.text) };
}
