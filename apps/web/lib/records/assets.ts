import { ID, Query } from "node-appwrite";
import { logChange } from "../audit";
import { COLLECTIONS } from "../collection-names";
import { fetchHomeCurrencyRate } from "../fx";
import { isFuture, loadAssets, prepareBalances, reviewScreenshots, type Asset } from "../imports/balances";
import { isAppwriteError, listAll, type Document } from "../imports/store";
import { centsToAmount, parseCents, parseIsoDate } from "../imports/values";
import { isAtLimit } from "../plans";
import { Problem } from "../problem";
import type { ApiContext } from "../workspace-types";

/** Assets, debts and their saved values. Used by the app's routes and by connected apps. */

/** Column sizes in the database, which refuses anything longer. */
const LENGTHS = { name: 120, type: 60, owner: 40, notes: 200 };

function checkLengths(fields: Partial<Record<keyof typeof LENGTHS, string>>) {
  for (const [field, limit] of Object.entries(LENGTHS)) {
    if ((fields[field as keyof typeof LENGTHS] ?? "").length > limit) {
      throw new Problem(`Keep the ${field} to ${limit} characters.`);
    }
  }
}

/** One record that has not been deleted. The same answer is given when it belongs to someone else. */
async function findRecord({ databases, config, workspaceId }: ApiContext, collection: string, id: string, missing: string) {
  let doc: Document | null = null;
  try {
    doc = (await databases.getDocument(config.databaseId, collection, id)) as Document;
  } catch (error) {
    // Appwrite answers 400 for text that could never be an ID.
    if (!isAppwriteError(error, 404) && !isAppwriteError(error, 400)) throw error;
  }
  if (!doc || doc.workspace_id !== workspaceId || doc.deleted_at) throw new Problem(missing, 404);
  return doc;
}

const findAsset = (ctx: ApiContext, id: string) =>
  findRecord(ctx, COLLECTIONS.ASSETS, id, "Asset not found or access denied.");

const listRecords = (ctx: ApiContext, collection: string, ...queries: string[]) =>
  listAll(ctx.databases, ctx.config.databaseId, collection, [Query.equal("workspace_id", ctx.workspaceId), ...queries]);

const update = (ctx: ApiContext, collection: string, id: string, data: Record<string, unknown>) =>
  ctx.databases.updateDocument(ctx.config.databaseId, collection, id, data);

/* ── Dates ──────────────────────────────────────────────── */

const sydneyDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" });
/** The day a value was recorded, as the user would name it. */
const dayOf = (at: number) => sydneyDay.format(at);
const dayOfText = (value: unknown) => {
  const at = Date.parse(String(value ?? ""));
  return Number.isFinite(at) ? dayOf(at) : "";
};

function pastDate(value: string): string {
  const date = parseIsoDate(value);
  if (!date || isFuture(date)) throw new Problem("Choose a date that is not in the future.");
  return date;
}

/* ── Assets ─────────────────────────────────────────────── */

type AssetFields = { name: string; type: string; owner: string; currency: string };
const describeAsset = (doc: Document) => ({
  asset_id: doc.$id,
  name: String(doc.name ?? ""),
  type: String(doc.type ?? ""),
  owner: String(doc.owner ?? ""),
  currency: String(doc.currency ?? ""),
  status: String(doc.status || "active"),
  disposed_on: dayOfText(doc.disposed_at) || null,
});

export async function createAsset(
  ctx: ApiContext,
  { name, type, owner = "Joint", currency = ctx.currency }: Pick<AssetFields, "name" | "type"> & Partial<AssetFields>,
  { allowDuplicate = true, first }: { allowDuplicate?: boolean; first?: { amount: string; date?: string } } = {}
) {
  checkLengths({ name, type, owner });
  const current = (await listRecords(ctx, COLLECTIONS.ASSETS)).filter((doc) => !doc.deleted_at && doc.status !== "disposed");
  const same = current.find((doc) => String(doc.name).trim().toLowerCase() === name.trim().toLowerCase());
  if (same && !allowDuplicate) {
    throw new Problem(`"${same.name}" already exists, with asset_id ${same.$id}. Nothing was added.`, 409);
  }
  if (isAtLimit(ctx.plan, current.length, "maxAssets")) {
    throw new Problem("Asset limit reached. Upgrade your plan to add more assets.", 403);
  }

  const id = ID.unique();
  // Worked out first, so a missing exchange rate stops everything before the asset exists.
  const values = first
    ? await prepareValues(ctx, [{ asset_id: id, ...first }], [{ id, name, type, currency, values: [] }])
    : [];
  await ctx.databases.createDocument(ctx.config.databaseId, COLLECTIONS.ASSETS, id, {
    workspace_id: ctx.workspaceId, name, type, owner, status: "active", currency, disposed_at: "",
  });
  await writeValues(ctx, values);
  await logChange(ctx, "create", "asset", id, `Created asset "${name}" (${type})`);
  return { id, first: values[0]?.data ?? null };
}

export async function updateAsset(
  ctx: ApiContext, id: string, change: Partial<AssetFields> & { status?: "active" | "disposed"; disposedAt?: string }
) {
  const { status, disposedAt, ...fields } = change;
  const updates: Record<string, unknown> = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  if (status !== undefined) {
    updates.status = status;
    // The charts drop an asset from this date, whatever its status says.
    updates.disposed_at = status === "disposed" ? disposedAt || new Date().toISOString() : "";
  } else if (disposedAt !== undefined) {
    updates.disposed_at = disposedAt;
  }
  if (Object.keys(updates).length === 0) throw new Problem("No updates provided.");
  checkLengths(fields);

  const doc = await findAsset(ctx, id);
  const before = describeAsset(doc);
  await update(ctx, COLLECTIONS.ASSETS, id, updates);
  await logChange(ctx, "update", "asset", id, `Updated asset "${before.name}" (${Object.keys(updates).join(", ")})`);
  return { before, after: describeAsset({ ...doc, ...updates }) };
}

/** Hide an asset and its values. The records stay in the database, marked as deleted. */
export async function deleteAsset(ctx: ApiContext, id: string) {
  const asset = describeAsset(await findAsset(ctx, id));
  const deleted_at = new Date().toISOString();
  const values = (await listRecords(ctx, COLLECTIONS.ASSET_VALUES, Query.equal("asset_id", id))).filter((doc) => !doc.deleted_at);
  for (const { $id } of values) await update(ctx, COLLECTIONS.ASSET_VALUES, $id, { deleted_at });
  // Last, so an interrupted delete can be run again.
  await update(ctx, COLLECTIONS.ASSETS, id, { deleted_at });
  await logChange(ctx, "delete", "asset", id, `Deleted asset "${asset.name}" and its ${values.length} saved value${values.length === 1 ? "" : "s"}`);
  return { asset, values: values.length };
}

/* ── Values ─────────────────────────────────────────────── */

const rateProblem = (error: unknown, currency = "") =>
  new Problem(error instanceof Error ? error.message : `Unable to fetch FX rate for ${currency}.`, 502);

type NewValue = {
  assetId?: string; assetName: string; assetType: string; value: number; currency?: string; source?: string; notes?: string;
};

/** Save values exactly as the app's own form sends them. */
export async function createValues(ctx: ApiContext, items: NewValue[], recordedAt = new Date().toISOString()) {
  const currencyOf = (item: NewValue) => (item.currency || ctx.currency).toUpperCase();
  for (const { assetName, assetType, notes } of items) checkLengths({ name: assetName, type: assetType, notes });
  // Every rate comes before any write, so a missing one leaves nothing half saved.
  const rates = new Map<string, Awaited<ReturnType<typeof fetchHomeCurrencyRate>>>();
  for (const currency of new Set(items.map(currencyOf))) {
    try {
      rates.set(currency, await fetchHomeCurrencyRate(currency, ctx.currency));
    } catch (error) {
      throw rateProblem(error, currency);
    }
  }
  for (const item of items) {
    const currency = currencyOf(item);
    const { rate, source } = rates.get(currency)!;
    await ctx.databases.createDocument(ctx.config.databaseId, COLLECTIONS.ASSET_VALUES, ID.unique(), {
      workspace_id: ctx.workspaceId,
      asset_id: item.assetId ?? "",
      asset_name: item.assetName,
      asset_type: item.assetType,
      value: String(item.value),
      currency,
      original_value: String(item.value),
      original_currency: currency,
      value_aud: String(item.value * rate),
      fx_rate: String(rate),
      fx_source: source,
      recorded_at: recordedAt,
      source: item.source ?? "manual",
      notes: item.notes ?? "",
    });
  }
  await logChange(ctx, "create", "asset_value", ctx.workspaceId, `Created ${items.length} asset value(s)`);
  return items.length;
}

export type ValueUpdate = { asset_id: string; amount: string; date?: string; currency?: string; notes?: string };

/** Check every value and convert its currency, following the same rules as an import. Saves nothing. */
async function prepareValues(ctx: ApiContext, updates: ValueUpdate[], assets: Asset[]) {
  const days = new Set<string>();
  const balances = updates.map((item, index) => {
    const asset = assets.find(({ id }) => id === item.asset_id);
    if (!asset) throw new Problem(`Unknown or disposed asset: ${item.asset_id}.`, 404);
    const date = pastDate(item.date ?? dayOf(Date.now()));
    const cents = parseCents(item.amount);
    if (cents === null || cents < 0) throw new Problem(`Give the value of "${asset.name}" as a positive amount. Debts are positive too.`);
    checkLengths({ notes: item.notes });
    const key = `${asset.id} ${date}`;
    if (days.has(key)) throw new Problem(`"${asset.name}" has two values for the same day. Send only one.`);
    days.add(key);
    return {
      index, label: asset.name, valueCents: cents, currency: item.currency ?? "", date, assetId: asset.id, assetSure: true,
    };
  });

  const [review] = reviewScreenshots([{ id: ID.unique(), fileName: "", institution: "", balances }], assets);
  const chosen = { ...review, balances: review.balances.map((balance) => ({ ...balance, include: true })) };
  const prepared = await prepareBalances(ctx, "", [chosen], assets, ctx.currency).catch((error: unknown) => {
    throw rateProblem(error);
  });

  return prepared.map(({ id, data: { draft_id: _none, ...data } }, index) => {
    const { values } = assets.find((asset) => asset.id === data.asset_id)!;
    const { date } = balances[index];
    const thatDay = values.find((saved) => dayOf(saved.at) === date);
    return {
      id,
      date,
      previous: values[0]
        ? { amount: centsToAmount(values[0].cents), currency: values[0].currency, date: dayOf(values[0].at) }
        : null,
      alreadySaved: thatDay !== undefined && centsToAmount(thatDay.cents) === data.value && thatDay.currency === data.currency,
      data: { ...data, source: "manual", notes: updates[index].notes ?? "" },
    };
  });
}

type PreparedValue = Awaited<ReturnType<typeof prepareValues>>[number];

const writeValues = ({ databases, config }: ApiContext, values: PreparedValue[]) =>
  Promise.all(values.map(({ id, data }) => databases.createDocument(config.databaseId, COLLECTIONS.ASSET_VALUES, id, data)));

/** Save new values for existing assets. One that is already saved for that day is skipped, so a retry is harmless. */
export async function updateValues(ctx: ApiContext, updates: ValueUpdate[]) {
  const values = await prepareValues(ctx, updates, await loadAssets(ctx));
  const fresh = values.filter((value) => !value.alreadySaved);
  await writeValues(ctx, fresh);
  if (fresh.length) {
    const names = fresh.map(({ data }) => `${data.asset_name} ${data.value} ${data.currency}`).join(", ");
    await logChange(
      ctx, "create", "asset_value", fresh.length === 1 ? fresh[0].id : ctx.workspaceId, `Updated asset values: ${names}`
    );
  }
  return values;
}

const describeValue = (doc: Document) => ({
  value_id: doc.$id,
  amount: String(doc.original_value || doc.value),
  currency: String(doc.original_currency || doc.currency || ""),
  date: dayOfText(doc.recorded_at),
  notes: String(doc.notes ?? ""),
});

/** Saved values of one asset, newest first. */
export async function listValues(
  ctx: ApiContext, assetId: string, { from = "", to = "9999", limit }: { from?: string; to?: string; limit: number }
) {
  const asset = describeAsset(await findAsset(ctx, assetId));
  const values = (await listRecords(ctx, COLLECTIONS.ASSET_VALUES, Query.equal("asset_id", assetId)))
    .filter((doc) => !doc.deleted_at)
    .sort((a, b) => Date.parse(String(b.recorded_at)) - Date.parse(String(a.recorded_at)))
    .map(describeValue)
    .filter(({ date }) => date >= from && date <= to);
  return { asset, matches: values.length, values: values.slice(0, limit) };
}

export async function deleteValue(ctx: ApiContext, id: string) {
  const doc = await findRecord(ctx, COLLECTIONS.ASSET_VALUES, id, "Asset value not found or access denied.");
  const value = { ...describeValue(doc), asset: String(doc.asset_name ?? "") };
  await update(ctx, COLLECTIONS.ASSET_VALUES, id, { deleted_at: new Date().toISOString() });
  await logChange(
    ctx, "delete", "asset_value", id, `Deleted the value of "${value.asset}" for ${value.date} (${value.amount} ${value.currency})`
  );
  return value;
}
