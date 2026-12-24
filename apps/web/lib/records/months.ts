import { ID, Query } from "node-appwrite";
import { logChange } from "../audit";
import { COLLECTIONS } from "../collection-names";
import { buildMonthlySnapshotPayload } from "../data";
import { listAll, type Document } from "../imports/store";
import { Problem } from "../problem";
import type { ApiContext } from "../workspace-types";

const list = (ctx: ApiContext, queries: string[] = []): Promise<Document[]> =>
  listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.MONTHLY_CLOSES, [Query.equal("workspace_id", ctx.workspaceId), ...queries]);

async function saveClose(ctx: ApiContext, month: string, data: Record<string, unknown>): Promise<string> {
  const [existing] = await list(ctx, [Query.equal("month", month)]);
  const doc = existing
    ? await ctx.databases.updateDocument(ctx.config.databaseId, COLLECTIONS.MONTHLY_CLOSES, existing.$id, data)
    : await ctx.databases.createDocument(ctx.config.databaseId, COLLECTIONS.MONTHLY_CLOSES, ID.unique(), {
      workspace_id: ctx.workspaceId, month, ...data,
    });
  return doc.$id;
}

/** Close a month and keep a copy of its totals. */
export async function closeMonth(ctx: ApiContext, month: string, notes = "") {
  const totals = await buildMonthlySnapshotPayload(ctx.workspaceId, month);
  if (!totals) throw new Problem("The month's totals could not be worked out. Try again.", 500);
  // The totals go first, so a month is never marked closed without them.
  const snapshot = await ctx.databases.createDocument(ctx.config.databaseId, COLLECTIONS.MONTHLY_SNAPSHOTS, ID.unique(), totals);
  const id = await saveClose(ctx, month, {
    status: "closed", closed_at: new Date().toISOString(), closed_by: "system", notes, snapshot_id: snapshot.$id,
  });
  void logChange(ctx, "create", "monthly_close", id, `Closed month ${month}`);
  return { snapshotId: String(snapshot.$id) };
}

export async function reopenMonth(ctx: ApiContext, month: string, notes = "") {
  const id = await saveClose(ctx, month, { status: "open", reopened_at: new Date().toISOString(), reopened_by: "system", notes });
  void logChange(ctx, "update", "monthly_close", id, `Reopened month ${month}`);
}

/** Every month that has been closed or reopened, newest first. */
export async function listMonths(ctx: ApiContext) {
  return (await list(ctx))
    .map((doc) => ({
      month: String(doc.month), status: String(doc.status),
      closed_at: doc.closed_at ? String(doc.closed_at) : null, notes: String(doc.notes ?? ""),
    }))
    .sort((a, b) => b.month.localeCompare(a.month));
}
