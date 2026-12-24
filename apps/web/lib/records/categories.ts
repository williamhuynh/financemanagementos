import { ID, Query } from "node-appwrite";
import { logChange } from "../audit";
import { isSystemCategory } from "../categories";
import { COLLECTIONS } from "../collection-names";
import { listAll, type Document } from "../imports/store";
import { Problem } from "../problem";
import type { ApiContext } from "../workspace-types";

type Group = "income" | "expense";
export type Category = { id: string; name: string; group: string; system: boolean };

/** Writes at once, kept low enough not to be refused by the database. */
const BATCH = 20;

export async function listCategories(ctx: ApiContext): Promise<Category[]> {
  const docs = await listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.CATEGORIES, [
    Query.equal("workspace_id", ctx.workspaceId),
  ]);
  return docs
    .map((doc) => {
      const name = String(doc.name ?? "").trim();
      return { id: doc.$id, name, group: String(doc.group || ""), system: isSystemCategory(name) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export async function findCategory(ctx: ApiContext, match: { id: string } | { name: string }): Promise<Category> {
  const found = (await listCategories(ctx)).find((item) => "id" in match ? item.id === match.id : sameName(item.name, match.name));
  if (!found) throw new Problem("Category not found", 404);
  return found;
}

/** Change every transaction in one category. Returns how many there were. */
async function moveTransactions(ctx: ApiContext, name: string, data: Record<string, unknown>): Promise<number> {
  const docs = await listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, [
    Query.equal("workspace_id", ctx.workspaceId), Query.equal("category_name", name),
  ]);
  for (let i = 0; i < docs.length; i += BATCH) {
    await Promise.all(docs.slice(i, i + BATCH).map((doc: Document) =>
      ctx.databases.updateDocument(ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, doc.$id, data)));
  }
  return docs.length;
}

async function requireFreeName(ctx: ApiContext, name: string, exceptId = "") {
  if (isSystemCategory(name)) throw new Problem(`"${name}" is a name Tandemly uses itself. Choose another.`);
  if ((await listCategories(ctx)).some((item) => item.id !== exceptId && sameName(item.name, name))) {
    throw new Problem("A category with this name already exists", 409);
  }
}

export async function createCategory(ctx: ApiContext, { name, group, color = "" }: { name: string; group: Group; color?: string }) {
  await requireFreeName(ctx, name);
  const doc = await ctx.databases.createDocument(ctx.config.databaseId, COLLECTIONS.CATEGORIES, ID.unique(), {
    workspace_id: ctx.workspaceId, name, group, color,
  });
  void logChange(ctx, "create", "category", doc.$id, `Created category "${name}"`);
  return { id: String(doc.$id), name, group, color: color || null, is_system: false };
}

export async function updateCategory(
  ctx: ApiContext, category: Category, { name, group, color }: { name?: string; group?: Group; color?: string }
): Promise<{ renamed: number }> {
  const renaming = name !== undefined && name !== category.name;
  if (category.system && (renaming || group !== undefined)) throw new Problem("This category is built in and cannot be changed");
  if (renaming) await requireFreeName(ctx, name, category.id);

  const data = { ...(renaming && { name }), ...(group !== undefined && { group }), ...(color !== undefined && { color }) };
  let renamed = 0;
  if (Object.keys(data).length > 0) {
    // Transactions first. If this stops part way, the old name still exists and it can be run again.
    if (renaming) renamed = await moveTransactions(ctx, category.name, { category_name: name });
    await ctx.databases.updateDocument(ctx.config.databaseId, COLLECTIONS.CATEGORIES, category.id, data);
    void logChange(ctx, "update", "category", category.id,
      `Updated category "${category.name}" (${renaming ? `now "${name}"` : Object.keys(data).join(", ")})`);
  }
  return { renamed };
}

/** Delete a category after moving its transactions to another. */
export async function deleteCategory(ctx: ApiContext, category: Category, moveTo: string): Promise<{ moved: number; to: string }> {
  if (category.system) throw new Problem("This category is built in and cannot be deleted");
  if (sameName(moveTo, category.name)) throw new Problem("Choose a different category to move its transactions to");
  const target = (await listCategories(ctx)).find((item) => sameName(item.name, moveTo));
  if (!target) throw new Problem(`There is no category called "${moveTo}" to move its transactions to`);

  const moved = await moveTransactions(ctx, category.name, {
    category_name: target.name, ...(target.name === "Uncategorised" && { needs_review: true }),
  });
  await ctx.databases.deleteDocument(ctx.config.databaseId, COLLECTIONS.CATEGORIES, category.id);
  void logChange(ctx, "delete", "category", category.id,
    `Deleted category "${category.name}", moved ${moved} transactions to "${target.name}"`);
  return { moved, to: target.name };
}
