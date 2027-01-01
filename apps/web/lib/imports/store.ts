import { createHash } from "node:crypto";
import { ID, Query, type Databases, type Models } from "node-appwrite";
import type { ApiContext } from "../workspace-types";
import { COLLECTIONS } from "../collection-names";
import { DEFAULT_CATEGORY_NAMES } from "../categories";
import type { PastTransaction } from "./categorise";
import type { SourceRows } from "./duplicates";
import { isStrongHint, memoryKey, type Account } from "./match-account";
import type { SignVote } from "./sign";
import type { Balance, BalanceCheck, ColumnMapping, ParsedRow, QuestionKind, Screenshot } from "./types";
import { parseCents, parseIsoDate } from "./values";

export type Document = Models.Document & Record<string, unknown>;
export type DraftContext = Pick<ApiContext, "databases" | "config" | "workspaceId"> & {
  user: Pick<ApiContext["user"], "$id">;
};

export type DraftStatus = "open" | "committing" | "committed" | "undone";
export type Draft = { id: string; status: DraftStatus };

export type DraftFile = {
  id: string;
  fileName: string;
  fileType: "csv" | "xlsx" | "pdf";
  account: string;
  owner: string;
  accountSure: boolean;
  fingerprint: string;
  mapping: ColumnMapping | null;
  /** What settled money in versus money out: the user, the account's last import, or detection. */
  signFrom: "user" | "account" | "detected";
  /** Hashed hints to remember with the account once the user approves. */
  hints: { key: string; strong: boolean }[];
  balanceCheck: BalanceCheck;
  questions: QuestionKind[];
  warnings: string[];
  /** A few raw rows, kept only while the user needs them to choose columns. */
  sample: { headers: string[]; rows: string[][] } | null;
  rows: ParsedRow[];
};

const PAGE_SIZE = 500;
const RECENT_LIMIT = 2000;

export const isAppwriteError = (error: unknown, code: number) =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;

export async function listAll(
  databases: Databases, databaseId: string, collection: string, queries: string[], max = Infinity
): Promise<Document[]> {
  const all: Document[] = [];
  while (all.length < max) {
    const page = await databases.listDocuments(databaseId, collection, [
      ...queries,
      Query.limit(PAGE_SIZE),
      ...(all.length ? [Query.cursorAfter(all[all.length - 1].$id)] : []),
    ]);
    all.push(...(page.documents as Document[]));
    if (page.documents.length < PAGE_SIZE) break;
  }
  return all;
}

/* ── Drafts ─────────────────────────────────────────────── */

const toDraft = (doc: Document): Draft => ({ id: doc.$id, status: doc.status as DraftStatus });

/** The user's unfinished import, if any. Each person has at most one. */
export async function findOpenDraft({ databases, config, workspaceId, user }: DraftContext) {
  const { documents } = await databases.listDocuments(config.databaseId, COLLECTIONS.IMPORT_DRAFTS, [
    Query.equal("workspace_id", workspaceId),
    Query.equal("created_by", user.$id),
    Query.equal("status", ["open", "committing"]),
    Query.orderDesc("$createdAt"),
    Query.limit(1),
  ]);
  return documents[0] ? toDraft(documents[0] as Document) : null;
}

/**
 * Start an import. Its ID follows from the user's previous one, so files sent at
 * the same moment all join the same import instead of each starting their own.
 */
export async function createDraft(ctx: DraftContext): Promise<Draft> {
  const { databases, config, workspaceId, user } = ctx;
  const { documents } = await databases.listDocuments(config.databaseId, COLLECTIONS.IMPORT_DRAFTS, [
    Query.equal("workspace_id", workspaceId), Query.equal("created_by", user.$id), Query.orderDesc("$createdAt"), Query.limit(1),
  ]);
  const id = createHash("sha256").update(JSON.stringify([workspaceId, user.$id, documents[0]?.$id ?? ""])).digest("hex").slice(0, 20);
  try {
    const doc = await databases.createDocument(config.databaseId, COLLECTIONS.IMPORT_DRAFTS, id, {
      workspace_id: workspaceId, created_by: user.$id, status: "open",
    });
    return toDraft(doc as Document);
  } catch (error) {
    const started = isAppwriteError(error, 409) ? await getDraft(ctx, id) : null;
    if (!started) throw error;
    return started;
  }
}

/** Look up a draft in this workspace. Anything else, including other workspaces, is null. */
export async function getDraft({ databases, config, workspaceId }: DraftContext, id: string) {
  const { documents } = await databases.listDocuments(config.databaseId, COLLECTIONS.IMPORT_DRAFTS, [
    Query.equal("$id", id), Query.equal("workspace_id", workspaceId), Query.limit(1),
  ]);
  return documents[0] ? toDraft(documents[0] as Document) : null;
}

/** The user's most recent saved import, which is the one they may want to undo. */
export async function findLastSaved({ databases, config, workspaceId, user }: DraftContext) {
  const { documents } = await databases.listDocuments(config.databaseId, COLLECTIONS.IMPORT_DRAFTS, [
    Query.equal("workspace_id", workspaceId),
    Query.equal("created_by", user.$id),
    Query.equal("status", ["committed"]),
    Query.orderDesc("$createdAt"),
    Query.limit(1),
  ]);
  return documents[0] ? toDraft(documents[0] as Document) : null;
}

export async function setDraftStatus({ databases, config }: DraftContext, id: string, status: DraftStatus) {
  await databases.updateDocument(config.databaseId, COLLECTIONS.IMPORT_DRAFTS, id, { status });
}

/* ── Files ──────────────────────────────────────────────── */

export type DraftContents = { files: DraftFile[]; screenshots: Screenshot[] };

const listDraftDocs = (ctx: DraftContext, draftId: string) =>
  listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.IMPORT_DRAFT_FILES, [
    Query.equal("workspace_id", ctx.workspaceId), Query.equal("draft_id", draftId), Query.orderAsc("$createdAt"),
  ]);

export async function loadDraftContents(ctx: DraftContext, draftId: string): Promise<DraftContents> {
  const docs = await listDraftDocs(ctx, draftId);
  const isImage = (doc: Document) => doc.file_type === "image";
  return {
    files: docs.filter((doc) => !isImage(doc)).map((doc) => ({
      id: doc.$id,
      fileName: String(doc.file_name),
      fileType: doc.file_type as DraftFile["fileType"],
      account: String(doc.account ?? ""),
      owner: String(doc.owner ?? ""),
      ...(JSON.parse(String(doc.details)) as Omit<DraftFile, "id" | "fileName" | "fileType" | "account" | "owner" | "rows">),
      rows: JSON.parse(String(doc.rows)) as ParsedRow[],
    })),
    screenshots: docs.filter(isImage).map((doc) => ({
      id: doc.$id,
      fileName: String(doc.file_name),
      ...(JSON.parse(String(doc.details)) as Pick<Screenshot, "institution">),
      balances: JSON.parse(String(doc.rows)) as Balance[],
    })),
  };
}

function fileData({ id: _id, fileName, fileType, account, owner, rows, ...details }: DraftFile) {
  return {
    file_name: fileName, file_type: fileType, account, owner,
    details: JSON.stringify(details), rows: JSON.stringify(rows),
  };
}

function screenshotData({ fileName, institution, balances }: Omit<Screenshot, "id">) {
  return {
    file_name: fileName, file_type: "image", account: "", owner: "",
    details: JSON.stringify({ institution }), rows: JSON.stringify(balances),
  };
}

/**
 * The ID for an uploaded file. The same file in the same draft always gets the
 * same one, so an upload that is sent again cannot add a second copy. Kept to
 * 20 characters because transaction IDs add a row number and hold 36.
 */
export const uploadId = (draftId: string, input: Buffer, columns = "") =>
  createHash("sha256").update(JSON.stringify([draftId, columns])).update(input).digest("hex").slice(0, 20);

export async function hasDraftFile(ctx: DraftContext, id: string) {
  try {
    await ctx.databases.getDocument(ctx.config.databaseId, COLLECTIONS.IMPORT_DRAFT_FILES, id);
    return true;
  } catch (error) {
    if (isAppwriteError(error, 404)) return false;
    throw error;
  }
}

async function addDraftDoc(ctx: DraftContext, draftId: string, data: Record<string, unknown>, id: string = ID.unique()) {
  try {
    await ctx.databases.createDocument(ctx.config.databaseId, COLLECTIONS.IMPORT_DRAFT_FILES, id, {
      workspace_id: ctx.workspaceId, draft_id: draftId, ...data,
    });
  } catch (error) {
    // The same upload, sent twice at once, has already been added.
    if (!isAppwriteError(error, 409)) throw error;
  }
  return id;
}

export const addDraftFile = (ctx: DraftContext, draftId: string, file: Omit<DraftFile, "id">, id?: string) =>
  addDraftDoc(ctx, draftId, fileData({ ...file, id: "" }), id);

export const addScreenshot = (ctx: DraftContext, draftId: string, shot: Omit<Screenshot, "id">, id?: string) =>
  addDraftDoc(ctx, draftId, screenshotData(shot), id);

export async function saveScreenshot(ctx: DraftContext, shot: Screenshot) {
  await ctx.databases.updateDocument(
    ctx.config.databaseId, COLLECTIONS.IMPORT_DRAFT_FILES, shot.id, screenshotData(shot)
  );
}

export async function saveDraftFile(ctx: DraftContext, file: DraftFile) {
  await ctx.databases.updateDocument(
    ctx.config.databaseId, COLLECTIONS.IMPORT_DRAFT_FILES, file.id, fileData(file)
  );
}

export async function deleteDraftFiles(ctx: DraftContext, ids: string[]) {
  await Promise.all(ids.map((id) =>
    ctx.databases.deleteDocument(ctx.config.databaseId, COLLECTIONS.IMPORT_DRAFT_FILES, id).catch((error: unknown) => {
      if (!isAppwriteError(error, 404)) throw error;
    })
  ));
}

/** Remove everything read into a draft, whatever kind of file it came from. */
export async function clearDraft(ctx: DraftContext, draftId: string) {
  await deleteDraftFiles(ctx, (await listDraftDocs(ctx, draftId)).map((doc) => doc.$id));
}

/* ── Saved transactions ─────────────────────────────────── */

export const accountOf = (doc: Document) => String(doc.source_account || doc.account_name || "");

function toComparable(doc: Document) {
  const amountCents = parseCents(String(doc.amount ?? ""));
  const date = parseIsoDate(String(doc.date ?? ""));
  return amountCents === null || !date ? null : { date, description: String(doc.description ?? ""), amountCents };
}

/** Saved transactions in a date range, both ends included. */
export async function listTransactions(ctx: DraftContext, from: string, to: string) {
  const docs = await listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, [
    Query.equal("workspace_id", ctx.workspaceId),
    // Imports before 2026 stored DD/MM/YYYY, which a text range cannot match.
    Query.or([
      Query.and([Query.greaterThanEqual("date", from), Query.lessThanEqual("date", to)]),
      Query.contains("date", ["/"]),
    ]),
  ]);
  return docs.filter((doc) => {
    const date = parseIsoDate(String(doc.date ?? ""));
    return date && date >= from && date <= to;
  });
}

/** Saved transactions in a date range, grouped by account. */
export async function loadStored(
  ctx: DraftContext, from: string, to: string, ignoreImportIds: ReadonlySet<string> = new Set()
): Promise<SourceRows[]> {
  const docs = await listTransactions(ctx, from, to);
  const byAccount = new Map<string, SourceRows>();
  for (const doc of docs) {
    const row = toComparable(doc);
    if (!row || ignoreImportIds.has(String(doc.import_id))) continue;
    const account = accountOf(doc);
    const group = byAccount.get(account) ?? { account, rows: [] };
    group.rows.push(row);
    byAccount.set(account, group);
  }
  return [...byAccount.values()];
}

/**
 * Recent transactions: the accounts they belong to, all of them as `history`,
 * and as `past` those with a category the user has accepted.
 */
export async function loadRecent(ctx: DraftContext): Promise<{
  accounts: KnownAccount[]; past: PastTransaction[]; history: PastTransaction[];
}> {
  const docs = await listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, [
    Query.equal("workspace_id", ctx.workspaceId), Query.orderDesc("$createdAt"),
  ], RECENT_LIMIT);
  // Newest first by real date, because older rows are stored as DD/MM/YYYY.
  const dateOf = (doc: Document) => parseIsoDate(String(doc.date ?? "")) ?? "";
  docs.sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
  const accounts = new Map<string, KnownAccount>();
  const past: PastTransaction[] = [];
  const history: PastTransaction[] = [];
  for (const doc of docs) {
    const name = accountOf(doc);
    if (name && name !== "Unassigned" && !accounts.has(name)) {
      accounts.set(name, { name, owner: String(doc.source_owner || "Joint"), lastDate: dateOf(doc) });
    }
    const row = toComparable(doc);
    if (!row) continue;
    const transaction = { ...row, category: String(doc.category_name ?? "") };
    history.push(transaction);
    if (!doc.needs_review) past.push(transaction);
  }
  return { accounts: [...accounts.values()].sort((a, b) => a.name.localeCompare(b.name)), past, history };
}

export type KnownAccount = Account & { lastDate: string };

/**
 * Every account with a saved transaction, and its latest one. Appwrite charges
 * for each row returned, so this steps from one account name to the next,
 * reading only the newest row of each, instead of reading the transactions.
 */
export async function loadAccounts(ctx: DraftContext): Promise<KnownAccount[]> {
  const inWorkspace = Query.equal("workspace_id", ctx.workspaceId);
  const newestOfEach = async (field: "source_account" | "account_name", filters: string[] = []) => {
    const rows: Document[] = [];
    for (let name = ""; ;) {
      const { documents: [row] } = await ctx.databases.listDocuments(ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, [
        inWorkspace, ...filters,
        // Only dates stored as YYYY-MM-DD sort by time. The rest are read below.
        Query.greaterThanEqual("date", "2000-01-01"), Query.lessThanEqual("date", "2099-12-31"),
        Query.greaterThan(field, name),
        Query.orderAsc(field), Query.orderDesc("date"), Query.orderDesc("$createdAt"), Query.limit(1),
      ]) as { documents: Document[] };
      if (!row) return rows;
      rows.push(row);
      name = String(row[field]);
    }
  };
  const found = await Promise.all([
    newestOfEach("source_account"),
    // Rows without a source account go by their account name, as in accountOf.
    newestOfEach("account_name", [Query.or([Query.isNull("source_account"), Query.equal("source_account", "")])]),
    listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.TRANSACTIONS, [
      inWorkspace, Query.contains("date", ["/"]), Query.orderDesc("$createdAt"),
    ], RECENT_LIMIT),
  ]);

  const accounts = new Map<string, KnownAccount>();
  for (const doc of found.flat()) {
    const name = accountOf(doc);
    const lastDate = parseIsoDate(String(doc.date ?? "")) ?? "";
    const known = accounts.get(name);
    if (!name || name === "Unassigned" || (known && known.lastDate >= lastDate)) continue;
    accounts.set(name, { name, owner: String(doc.source_owner || "Joint"), lastDate });
  }
  return [...accounts.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadCategories(ctx: DraftContext): Promise<string[]> {
  const docs = await listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.CATEGORIES, [
    Query.equal("workspace_id", ctx.workspaceId),
  ]);
  const names = docs.map((doc) => String(doc.name ?? "").trim()).filter(Boolean);
  return names.length ? names : [...DEFAULT_CATEGORY_NAMES];
}

/* ── Memory ─────────────────────────────────────────────── */

/** One document per workspace and key, so remembering twice cannot create two. */
const memoryId = (workspaceId: string, key: string) => memoryKey(workspaceId, key).slice(0, 36);

export async function recall<T>({ databases, config, workspaceId }: DraftContext, key: string): Promise<T | null> {
  try {
    const doc = await databases.getDocument(config.databaseId, COLLECTIONS.IMPORT_MEMORY, memoryId(workspaceId, key));
    return JSON.parse(String((doc as Document).value)) as T;
  } catch (error) {
    if (isAppwriteError(error, 404)) return null;
    throw error;
  }
}

export async function remember({ databases, config, workspaceId }: DraftContext, key: string, value: unknown) {
  const id = memoryId(workspaceId, key);
  const data = { workspace_id: workspaceId, value: JSON.stringify(value) };
  try {
    await databases.updateDocument(config.databaseId, COLLECTIONS.IMPORT_MEMORY, id, data);
  } catch (error) {
    if (!isAppwriteError(error, 404)) throw error;
    await databases.createDocument(config.databaseId, COLLECTIONS.IMPORT_MEMORY, id, data);
  }
}

export const recallAccounts = async (ctx: DraftContext, key: string) => (await recall<Account[]>(ctx, key)) ?? [];
export const recallMapping = (ctx: DraftContext, fingerprint: string) =>
  recall<ColumnMapping>(ctx, memoryKey("layout", fingerprint));

/**
 * Whether this account's files write spending as positive amounts. Kept per
 * account as well as layout, because two accounts can share one layout.
 */
const signKey = (account: string, fingerprint: string) =>
  memoryKey("sign", JSON.stringify([account, fingerprint]));

/** What the user last chose for this account, compared with the amounts as currently read. */
export async function recallSign(
  ctx: DraftContext, account: string, { mapping, fingerprint }: Pick<DraftFile, "mapping" | "fingerprint">
): Promise<SignVote> {
  if (!account || !mapping) return null;
  const inverted = await recall<boolean>(ctx, signKey(account, fingerprint));
  return inverted === null ? null : inverted === mapping.invertAmount ? "same" : "reversed";
}

export function makeHint(kind: "number" | "file", value: string) {
  return { key: memoryKey(kind, value), strong: kind === "number" || isStrongHint(value) };
}

/** Learn from approved files only, so a wrong guess is never reinforced. */
export async function rememberFile(ctx: DraftContext, file: DraftFile) {
  if (file.mapping && file.fingerprint) {
    await remember(ctx, memoryKey("layout", file.fingerprint), file.mapping);
    if (file.signFrom !== "detected") {
      await remember(ctx, signKey(file.account, file.fingerprint), file.mapping.invertAmount);
    }
  }
  const account: Account = { name: file.account, owner: file.owner };
  for (const { key, strong } of file.hints) {
    const others = strong ? [] : (await recallAccounts(ctx, key)).filter((item) => item.name !== account.name);
    await remember(ctx, key, [...others, account]);
  }
}
