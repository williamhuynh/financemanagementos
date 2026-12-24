import { Query } from "node-appwrite";
import { z } from "zod";
import { logChange } from "../../audit";
import { COLLECTIONS } from "../../collection-names";
import { deleteImport } from "../../imports/delete-import";
import { WORK_BUDGET_MS } from "../../imports/route-helpers";
import { isAppwriteError, listAll } from "../../imports/store";
import { commitCashNotes, deleteCashNote, getCashNote, listCashNotes } from "../../records/cash";
import { createCategory, deleteCategory, findCategory, listCategories, updateCategory } from "../../records/categories";
import { closeMonth, listMonths, reopenMonth } from "../../records/months";
import type { ApiContext } from "../../workspace-types";
import { ToolProblem } from "../problem";
import { ADDS, amount, CHANGES, month, READS, recordId, type AddTool } from "../tool";

const name = z.string().trim().min(1).max(80);
const group = z.enum(["income", "expense"]);

/** Categories, months, cash notes, past imports and the activity history. */
export function addBookkeepingTools(tool: AddTool, ctx: ApiContext) {
  addCategoryTools(tool, ctx);
  addMonthTools(tool, ctx);
  addCashNoteTools(tool, ctx);
  addImportHistoryTools(tool, ctx);
}

function addCategoryTools(tool: AddTool, ctx: ApiContext) {
  tool("list_categories", "read", READS, {
    title: "Categories",
    description: "List every category, whether it is income or expense, and which are built in and cannot be changed.",
    input: z.object({}),
  }, async () => ({
    categories: (await listCategories(ctx)).map(({ name, group, system }) => ({ name, group: group || null, built_in: system })),
  }));

  tool("add_category", "admin", ADDS, {
    title: "Add a category",
    description: "Add a spending or income category.",
    input: z.object({ name, group }),
  }, async (category) => {
    const { name, group } = await createCategory(ctx, category);
    return { added: { name, group } };
  });

  tool("update_category", "admin", CHANGES, {
    title: "Rename or change a category",
    description: "Rename a category, which also updates every transaction in it, or change whether it is income or expense. If it fails part way, call it again.",
    input: z.object({ name: name.describe("Its name now"), new_name: name.optional(), group: group.optional() }),
  }, async ({ name, new_name, group }) => {
    if (!new_name && !group) throw new ToolProblem("Give a new_name or a group.");
    const before = await findCategory(ctx, { name });
    const { renamed } = await updateCategory(ctx, before, { name: new_name, group });
    return {
      before: { name: before.name, group: before.group || null },
      now: { name: new_name ?? before.name, group: group ?? (before.group || null) },
      transactions_updated: renamed,
    };
  });

  tool("delete_category", "admin", CHANGES, {
    title: "Delete a category",
    description: "Delete a category after moving its transactions to another. Tell the user where they will go first: this cannot be undone in one step.",
    input: z.object({ name, move_to: name.describe("The category its transactions go to") }),
  }, async ({ name, move_to }) => {
    const category = await findCategory(ctx, { name });
    const { moved, to } = await deleteCategory(ctx, category, move_to);
    return { deleted: { name: category.name, group: category.group || null }, transactions_moved: moved, moved_to: to };
  });
}

function addMonthTools(tool: AddTool, ctx: ApiContext) {
  tool("list_months", "read", READS, {
    title: "Closed months",
    description: "List months that have been closed or reopened. A month not listed has never been closed.",
    input: z.object({}),
  }, async () => ({ months: await listMonths(ctx) }));

  tool("close_month", "admin", CHANGES, {
    title: "Close a month",
    description: "Mark a month as finished and keep a copy of its totals. Closing it again updates that copy. Check first for missing accounts and uncategorised transactions.",
    input: z.object({ month, notes: z.string().trim().max(200).optional() }),
  }, async ({ month, notes }) => {
    if (month > new Date().toISOString().slice(0, 7)) throw new ToolProblem("That month has not started yet.");
    await closeMonth(ctx, month, notes);
    return { month, status: "closed" };
  });

  tool("reopen_month", "admin", CHANGES, {
    title: "Reopen a month",
    description: "Mark a closed month as open again.",
    input: z.object({ month, notes: z.string().trim().max(200).optional() }),
  }, async ({ month, notes }) => {
    if (!(await listMonths(ctx)).some((item) => item.month === month && item.status === "closed")) {
      throw new ToolProblem("That month is not closed.");
    }
    await reopenMonth(ctx, month, notes);
    return { month, status: "open" };
  });
}

function addCashNoteTools(tool: AddTool, ctx: ApiContext) {
  tool("list_cash_notes", "read", READS, {
    title: "Cash notes",
    description: "List notes the user jotted or dictated on the Cash page that are not yet transactions.",
    input: z.object({}),
  }, async () => ({ notes: await listCashNotes(ctx) }));

  tool("save_cash_note", "admin", ADDS, {
    title: "Turn a cash note into transactions",
    description: "Save the items in one cash note as cash transactions and mark the note done. Use only items and amounts the note states. To record cash that is not in a note, use add_transactions with the account Cash.",
    input: z.object({
      note_id: recordId,
      items: z.array(z.object({
        description: z.string().trim().min(1).max(200),
        amount: amount.describe("Always positive. The note says whether it is money in or out."),
        category: name,
      })).min(1).max(100),
    }),
  }, async ({ note_id, items }) => {
    if ((await getCashNote(ctx, note_id)).status === "committed") throw new ToolProblem("This note is already saved.");
    const known = await listCategories(ctx);
    const rows = items.map((item) => {
      const category = known.find((entry) => entry.name.toLowerCase() === item.category.toLowerCase());
      if (!category) throw new ToolProblem(`There is no category called "${item.category}". Use one from list_categories.`);
      if (!(Number(item.amount) > 0)) throw new ToolProblem("Every amount must be more than zero.");
      return { description: item.description, amount: Number(item.amount), category: category.name };
    });
    const { transactionIds } = await commitCashNotes(ctx, [{ logId: note_id, items: rows }]);
    return { saved: transactionIds.length, transaction_ids: transactionIds };
  });

  tool("delete_cash_note", "delete", CHANGES, {
    title: "Delete a cash note",
    description: "Delete a cash note. Transactions already saved from it stay.",
    input: z.object({ note_id: recordId }),
  }, async ({ note_id }) => ({ deleted: await deleteCashNote(ctx, note_id) }));
}

function addImportHistoryTools(tool: AddTool, ctx: ApiContext) {
  const { databases, config, workspaceId } = ctx;

  tool("list_imports", "read", READS, {
    title: "Past imports",
    description: "List files already imported, newest first.",
    input: z.object({ limit: z.number().int().min(1).max(200).default(30) }),
  }, async ({ limit }) => {
    const docs = await listAll(databases, config.databaseId, COLLECTIONS.IMPORTS, [Query.equal("workspace_id", workspaceId)]);
    docs.sort((a, b) => String(b.uploaded_at).localeCompare(String(a.uploaded_at)));
    return {
      total: docs.length,
      imports: docs.slice(0, limit).map((doc) => ({
        import_id: doc.$id, file_name: String(doc.file_name || ""), account: String(doc.source_account || ""),
        rows: Number(doc.row_count ?? 0), imported_at: String(doc.uploaded_at),
      })),
    };
  });

  tool("delete_import", "delete", CHANGES, {
    title: "Delete one imported file",
    description: "Delete one file from list_imports together with every transaction it added. This cannot be undone, so tell the user the file name and row count and get their yes. To reverse a whole import that also saved balances, use undo_import. If the result has done: false, call it again.",
    input: z.object({ import_id: recordId }),
  }, async ({ import_id }) => {
    const doc = await databases.getDocument(config.databaseId, COLLECTIONS.IMPORTS, import_id).catch((error: unknown) => {
      if (isAppwriteError(error, 404)) return null;
      throw error;
    });
    if (doc?.workspace_id !== workspaceId) throw new ToolProblem("Import not found.");
    const counts = { transactions: 0, transferPairs: 0 };
    const done = await deleteImport(databases, config.databaseId, workspaceId, import_id, { deadline: Date.now() + WORK_BUDGET_MS, counts });
    await logChange(ctx, "delete", "import", import_id, `Deleted import "${doc.file_name}" (${counts.transactions} ${counts.transactions === 1 ? "transaction" : "transactions"})`);
    return { done, file_name: String(doc.file_name || ""), transactions_deleted: counts.transactions };
  });

  tool("recent_changes", "read", READS, {
    title: "Recent changes",
    description: "The activity history: what was changed in Tandemly, when, and by which connected app. Newest first. Starts on 24/12/2026.",
    input: z.object({ limit: z.number().int().min(1).max(100).default(30) }),
  }, async ({ limit }) => {
    const { documents } = await databases.listDocuments(config.databaseId, COLLECTIONS.AUDIT_LOGS, [
      Query.equal("workspace_id", workspaceId), Query.orderDesc("created_at"), Query.limit(limit),
    ]);
    return {
      changes: (documents as Record<string, unknown>[]).map((doc) => ({
        at: String(doc.created_at), by_you: doc.user_id === ctx.user.$id, summary: String(doc.summary),
      })),
    };
  });
}
