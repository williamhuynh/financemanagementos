import { ID, Query } from "node-appwrite";
import { logChange } from "../audit";
import { COLLECTIONS } from "../collection-names";
import { normaliseText } from "../imports/duplicates";
import { accountOf, isAppwriteError, listAll, listTransactions, type Document } from "../imports/store";
import { parseIsoDate } from "../imports/values";
import { Problem } from "../problem";
import type { ApiContext } from "../workspace-types";
import { describeTransaction, inBatches, loadOwned, loadTransactions, signedCents } from "./transactions";

const DAY = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 5;
const MAX_RANGE_DAYS = 366;

export type PairRequest = { fromId: string; toId: string };

/** Pairs that include any of these transactions, on either side. */
async function pairsOf(ctx: ApiContext, ids: string[]): Promise<Document[]> {
  const sides = await Promise.all(["from_transaction_id", "to_transaction_id"].map((side) =>
    listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.TRANSFER_PAIRS, [
      Query.equal("workspace_id", ctx.workspaceId), Query.equal(side, ids),
    ])));
  return [...new Map(sides.flat().map((pair) => [pair.$id, pair])).values()];
}

const removePairs = (ctx: ApiContext, pairs: Document[]) => inBatches(pairs, (pair) =>
  ctx.databases.deleteDocument(ctx.config.databaseId, COLLECTIONS.TRANSFER_PAIRS, pair.$id).catch((error: unknown) => {
    if (!isAppwriteError(error, 404)) throw error;
  }));

export const removePairsOf = async (ctx: ApiContext, ids: string[]) => removePairs(ctx, await pairsOf(ctx, ids));

/** Pair money out of one account with money into another. Every pair is checked before any is saved. */
export async function matchTransfers(ctx: ApiContext, requests: PairRequest[]) {
  const wanted = [...new Map(requests.map((pair) => [`${pair.fromId} ${pair.toId}`, pair])).values()];
  const ids = wanted.flatMap(({ fromId, toId }) => [fromId, toId]);
  if (new Set(ids).size !== ids.length) throw new Problem("A transaction can only be in one transfer.");
  const [docs, existing] = await Promise.all([loadTransactions(ctx, ids), pairsOf(ctx, ids)]);
  const byId = new Map(docs.map((doc) => [doc.$id, doc]));

  const checked = wanted.map(({ fromId, toId }) => {
    const saved = existing.find((pair) => pair.from_transaction_id === fromId && pair.to_transaction_id === toId);
    if (saved) return { fromId, toId, pairId: saved.$id, isNew: false };
    const used = existing.flatMap((pair) => [pair.from_transaction_id, pair.to_transaction_id]);
    const taken = [fromId, toId].find((id) => used.includes(id));
    if (taken) throw new Problem(`Transaction ${taken} is already matched to another one.`, 409);
    if (signedCents(byId.get(fromId)!) >= 0 || signedCents(byId.get(toId)!) <= 0) {
      throw new Problem("A transfer needs money out first, then money in.");
    }
    return { fromId, toId, pairId: ID.unique(), isNew: true };
  });

  const fresh = checked.filter((pair) => pair.isNew);
  await inBatches(fresh, ({ fromId, toId, pairId }) =>
    ctx.databases.createDocument(ctx.config.databaseId, COLLECTIONS.TRANSFER_PAIRS, pairId, {
      workspace_id: ctx.workspaceId, from_transaction_id: fromId, to_transaction_id: toId, matched_at: new Date().toISOString(),
    }));
  if (fresh.length) {
    await logChange(ctx, "create", "transfer_pair", fresh[0].pairId, `Matched ${fresh.length} transfer${fresh.length === 1 ? "" : "s"}`);
  }
  return checked;
}

export async function unmatchTransfers(ctx: ApiContext, pairIds: string[]): Promise<Document[]> {
  const pairs = await loadOwned(ctx, COLLECTIONS.TRANSFER_PAIRS, [...new Set(pairIds)], "Transfer pair");
  await removePairs(ctx, pairs);
  await logChange(ctx, "delete", "transfer_pair", pairs[0].$id, `Unmatched ${pairs.length} transfer${pairs.length === 1 ? "" : "s"}`);
  return pairs;
}

const shift = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

/** Money that seems to have moved between two accounts here, and the transfers already matched. */
export async function findTransfers(ctx: ApiContext, from: string, to: string) {
  if (!parseIsoDate(from) || !parseIsoDate(to)) throw new Problem("Use real dates.");
  const days = (Date.parse(to) - Date.parse(from)) / DAY;
  if (days < 0 || days > MAX_RANGE_DAYS) throw new Problem("Choose a range of up to a year, earliest first.");
  const [docs, pairs] = await Promise.all([
    // Either side may fall just outside the range.
    listTransactions(ctx, shift(from, -WINDOW_DAYS), shift(to, WINDOW_DAYS)),
    listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.TRANSFER_PAIRS, [Query.equal("workspace_id", ctx.workspaceId)]),
  ]);
  const byId = new Map(docs.map((doc) => [doc.$id, doc]));
  const paired = new Set(pairs.flatMap((pair) => [String(pair.from_transaction_id), String(pair.to_transaction_id)]));
  const dateOf = (doc: Document) => parseIsoDate(String(doc.date))!;
  const inRange = (doc?: Document) => Boolean(doc && dateOf(doc) >= from && dateOf(doc) <= to);

  const free = docs.filter((doc) => !paired.has(doc.$id));
  const keyOf = (doc: Document) => `${String(doc.currency || ctx.currency).toUpperCase()} ${Math.abs(signedCents(doc))}`;
  const inflows = new Map<string, Document[]>();
  for (const doc of free.filter((item) => signedCents(item) > 0)) {
    inflows.set(keyOf(doc), [...(inflows.get(keyOf(doc)) ?? []), doc]);
  }
  const options = free.filter((doc) => signedCents(doc) < 0).flatMap((out) =>
    (inflows.get(keyOf(out)) ?? []).map((into) => ({
      out, into, gap: Math.abs(Date.parse(dateOf(out)) - Date.parse(dateOf(into))) / DAY,
    })))
    .filter(({ out, into, gap }) => gap <= WINDOW_DAYS && normaliseText(accountOf(out)) !== normaliseText(accountOf(into)))
    .sort((a, b) => a.gap - b.gap || dateOf(b.out).localeCompare(dateOf(a.out)));

  const choices = new Map<string, number>();
  for (const { out, into } of options) for (const { $id } of [out, into]) choices.set($id, (choices.get($id) ?? 0) + 1);
  const used = new Set<string>();
  const suggestions = options.filter(({ out, into }) => {
    if (used.has(out.$id) || used.has(into.$id)) return false;
    used.add(out.$id).add(into.$id);
    return inRange(out) || inRange(into);
  });
  const show = (doc?: Document) => (doc ? describeTransaction(ctx, doc) : null);
  return {
    suggestions: suggestions.map(({ out, into, gap }) => ({
      from: show(out), to: show(into), days_apart: gap,
      ambiguous: choices.get(out.$id)! > 1 || choices.get(into.$id)! > 1,
    })),
    matched: pairs
      .map((pair) => ({
        pair_id: pair.$id, from: byId.get(String(pair.from_transaction_id)), to: byId.get(String(pair.to_transaction_id)),
      }))
      .filter((pair) => inRange(pair.from) || inRange(pair.to))
      .map((pair) => ({ pair_id: pair.pair_id, from: show(pair.from), to: show(pair.to) })),
  };
}
