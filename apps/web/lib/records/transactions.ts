import { ID, Query } from "node-appwrite";
import { logChange } from "../audit";
import { SYSTEM_CATEGORIES } from "../categories";
import { COLLECTIONS } from "../collection-names";
import { isFuture } from "../imports/balances";
import { MAX_DESCRIPTION, normaliseText } from "../imports/duplicates";
import { accountOf, isAppwriteError, listAll, listTransactions, loadCategories, loadRecent, type Document } from "../imports/store";
import { centsToAmount, parseCents, parseIsoDate } from "../imports/values";
import { Problem } from "../problem";
import type { ApiContext } from "../workspace-types";
import { removePairsOf } from "./transfers";

export const CASH_ACCOUNT = "Cash";
const UNCATEGORISED = "Uncategorised";
const TRANSFER = "Transfer";

export type NewTransaction = {
  date: string; amountCents: number; description: string; account: string;
  owner?: string; category?: string; currency?: string; notes?: string;
};

/* ── Reading ────────────────────────────────────────────── */

/** Older rows may store a plain amount and give the direction separately. */
export function signedCents(doc: Document): number {
  const cents = parseCents(String(doc.amount ?? "")) ?? 0;
  if (doc.direction === "debit") return -Math.abs(cents);
  return doc.direction === "credit" ? Math.abs(cents) : cents;
}

/** Records in this workspace, in the order asked. Refuses if any is missing or belongs elsewhere. */
export async function loadOwned(ctx: ApiContext, collection: string, ids: string[], label: string): Promise<Document[]> {
  const docs = await listAll(ctx.databases, ctx.config.databaseId, collection, [
    Query.equal("$id", ids), Query.equal("workspace_id", ctx.workspaceId),
  ]);
  const byId = new Map(docs.map((doc) => [doc.$id, doc]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) {
    throw new Problem(ids.length === 1 ? `${label} not found.` : `${label} not found: ${missing.join(", ")}. Nothing was changed.`, 404);
  }
  return ids.map((id) => byId.get(id)!);
}

export const loadTransactions = (ctx: ApiContext, ids: string[]) =>
  loadOwned(ctx, COLLECTIONS.TRANSACTIONS, ids, "Transaction");

/** A transaction as connected apps see it. */
export function describeTransaction(ctx: ApiContext, doc: Document) {
  return {
    transaction_id: doc.$id,
    date: parseIsoDate(String(doc.date ?? "")) ?? "",
    amount: centsToAmount(signedCents(doc)),
    currency: String(doc.currency || ctx.currency),
    description: String(doc.description ?? ""),
    account: accountOf(doc),
    category: String(doc.category_name || UNCATEGORISED),
    ...(doc.notes ? { notes: String(doc.notes) } : {}),
  };
}

/* ── Writing ────────────────────────────────────────────── */

/** Few enough at once that Appwrite does not refuse some. */
export async function inBatches<T, R>(items: T[], run: (item: T) => Promise<R>, size = 10): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) results.push(...await Promise.all(items.slice(i, i + size).map(run)));
  return results;
}

/** Save new transactions, checking every one before writing any. */
export async function createTransactions(ctx: ApiContext, rows: NewTransaction[]): Promise<Document[]> {
  const ready = rows.map(({ date: given, amountCents, description, account, owner, category, currency, notes }) => {
    const date = parseIsoDate(given);
    if (!date) throw new Problem(`${given} is not a real date.`);
    if (!amountCents) throw new Problem("Amount cannot be zero");
    const tooLong = (name: string, value: string | undefined, max: number) => {
      if (value && value.length > max) throw new Problem(`${name} can be at most ${max} characters.`);
    };
    tooLong("Description", description, MAX_DESCRIPTION);
    tooLong("Notes", notes, 200);
    tooLong("Account", account, 120);
    tooLong("Category", category, 80);
    const id = ID.unique();
    const category_name = category?.trim() || UNCATEGORISED;
    return {
      id,
      data: {
        workspace_id: ctx.workspaceId,
        import_id: `manual-${id}`,
        date,
        description,
        amount: centsToAmount(amountCents),
        currency: currency || ctx.currency,
        account_name: account,
        source_account: account,
        ...(owner && { source_owner: owner }),
        category_name,
        direction: amountCents < 0 ? "debit" : "credit",
        is_transfer: category_name === TRANSFER,
        needs_review: category_name === UNCATEGORISED,
        ...(notes && { notes }),
      },
    };
  });
  const saved = await inBatches(ready, ({ id, data }) =>
    ctx.databases.createDocument(ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, id, data) as Promise<Document>);
  const [first] = ready;
  await logChange(ctx, "create", "transaction", saved[0].$id, saved.length === 1
    ? `Added transaction "${first.data.description}" ${first.data.amount} to ${first.data.account_name}`
    : `Added ${saved.length} transactions`);
  return saved;
}

const rowKey = (account: string, date: string, cents: number, description: string) =>
  JSON.stringify([normaliseText(account), date, cents, normaliseText(description)]);

/**
 * Add transactions an app was told about. Accounts and categories must exist, so
 * a slip cannot create new ones, and rows already saved are left out, so asking
 * again after a lost reply is harmless.
 */
export async function addTransactions(
  ctx: ApiContext, rows: NewTransaction[], { newAccount = false, allowDuplicates = false } = {}
) {
  const [{ accounts }, categories] = await Promise.all([loadRecent(ctx), loadCategories(ctx)]);
  const ready = rows.map((row): NewTransaction => {
    const date = parseIsoDate(row.date);
    if (!date) throw new Problem(`${row.date} is not a real date.`);
    if (isFuture(date)) throw new Problem(`${row.date} is in the future.`);
    const wanted = row.account.trim().toLowerCase();
    const known = accounts.find(({ name }) => name.toLowerCase() === wanted);
    const isCash = wanted === CASH_ACCOUNT.toLowerCase();
    if (!known && !isCash && !newAccount) {
      const names = [...new Set([CASH_ACCOUNT, ...accounts.map(({ name }) => name)])];
      throw new Problem(`There is no account called "${row.account}". Use one of: ${names.join("; ")}. To start a new account, check with the user and set new_account.`);
    }
    return {
      ...row, date,
      account: known?.name ?? (isCash ? CASH_ACCOUNT : row.account.trim()),
      owner: known?.owner,
      category: row.category && matchCategory(categories, row.category),
    };
  });

  const saved = new Map<string, number>();
  if (!allowDuplicates) {
    const dates = ready.map((row) => row.date).sort();
    for (const doc of await listTransactions(ctx, dates[0], dates[dates.length - 1])) {
      const key = rowKey(accountOf(doc), parseIsoDate(String(doc.date))!, signedCents(doc), String(doc.description ?? ""));
      saved.set(key, (saved.get(key) ?? 0) + 1);
    }
  }
  const skipped: NewTransaction[] = [];
  const fresh = ready.filter((row) => {
    const key = rowKey(row.account, row.date, row.amountCents, row.description);
    const left = saved.get(key) ?? 0;
    if (!left) return true;
    // Two identical rows can both be real, so each saved one explains only one of them.
    saved.set(key, left - 1);
    skipped.push(row);
    return false;
  });
  return { added: fresh.length ? await createTransactions(ctx, fresh) : [], skipped };
}

function matchCategory(categories: string[], wanted: string): string {
  const all = [...new Set([...categories, ...SYSTEM_CATEGORIES])];
  const found = all.find((name) => name.toLowerCase() === wanted.trim().toLowerCase());
  if (!found) throw new Problem(`There is no category called "${wanted}". Use one of: ${all.join("; ")}.`);
  return found;
}

/** Change the category or transfer mark. Returns the transactions as they were before. */
export async function updateTransactions(
  ctx: ApiContext, ids: string[], { category, isTransfer }: { category?: string; isTransfer?: boolean }
): Promise<Document[]> {
  const category_name = category === undefined ? undefined : category.trim() || UNCATEGORISED;
  const changes = {
    ...(category_name !== undefined && { category_name, needs_review: category_name === UNCATEGORISED }),
    ...(isTransfer !== undefined && { is_transfer: isTransfer }),
  };
  if (!Object.keys(changes).length) throw new Problem("No updates provided.");
  const before = await loadTransactions(ctx, [...new Set(ids)]);
  await inBatches(before, (doc) => ctx.databases.updateDocument(ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, doc.$id, changes));
  const what = before.length === 1 ? `transaction "${before[0].description}"` : `${before.length} transactions`;
  await logChange(ctx, "update", "transaction", before[0].$id,
    `Updated ${what}${category_name === undefined ? "" : `: category "${category_name}"`}`);
  return before;
}

/** Set a category that must already exist. "Transfer" also marks the rows as transfers, as the app does. */
export async function categoriseTransactions(ctx: ApiContext, ids: string[], wanted: string) {
  const category = matchCategory(await loadCategories(ctx), wanted);
  const before = await updateTransactions(ctx, ids, { category, isTransfer: category === TRANSFER });
  return { category, before };
}

/** Delete transactions and any transfer pairs they are in. Returns what was removed. */
export async function deleteTransactions(ctx: ApiContext, ids: string[]): Promise<Document[]> {
  const docs = await loadTransactions(ctx, [...new Set(ids)]);
  await removePairsOf(ctx, docs.map((doc) => doc.$id));
  await inBatches(docs, (doc) =>
    ctx.databases.deleteDocument(ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, doc.$id).catch((error: unknown) => {
      if (!isAppwriteError(error, 404)) throw error;
    }));
  await logChange(ctx, "delete", "transaction", docs[0].$id, docs.length === 1
    ? `Deleted transaction "${docs[0].description}" ${centsToAmount(signedCents(docs[0]))}`
    : `Deleted ${docs.length} transactions`);
  return docs;
}
