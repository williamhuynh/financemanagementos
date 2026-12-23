import { Query } from "node-appwrite";
import { COLLECTIONS } from "../collection-names";
import { fetchHomeCurrencyRate } from "../fx";
import { normaliseText } from "./duplicates";
import { memoryKey } from "./match-account";
import { isAppwriteError, listAll, recall, remember, type DraftContext } from "./store";
import type { Balance, QuestionKind, Screenshot } from "./types";
import { centsToAmount, parseCents, parseIsoDate } from "./values";

type SavedValue = { cents: number; currency: string; at: number };
export type Asset = {
  id: string; name: string; type: string; currency: string;
  /** Saved values, newest first. */
  values: SavedValue[];
};

export type ReviewBalance = Balance & {
  /** The asset's latest saved value. */
  previous: { valueCents: number; currency: string; date: string } | null;
  alreadySaved: boolean;
  /** Another balance here is for the same asset and day. */
  clash: boolean;
  bigChange: boolean;
  /** Dated before the asset's latest value, so it fills in history only. */
  older: boolean;
  include: boolean;
};
export type ReviewScreenshot = Omit<Screenshot, "balances"> & { balances: ReviewBalance[]; questions: QuestionKind[] };

const DAY = 24 * 60 * 60 * 1000;
const BIG_CHANGE = 0.25;

/** Active assets with their saved values, leaving out any this draft has already written. */
export async function loadAssets(ctx: DraftContext, draftId = ""): Promise<Asset[]> {
  const list = (collection: string) =>
    listAll(ctx.databases, ctx.config.databaseId, collection, [Query.equal("workspace_id", ctx.workspaceId)]);
  const [assets, values] = await Promise.all([list(COLLECTIONS.ASSETS), list(COLLECTIONS.ASSET_VALUES)]);
  return assets
    .filter((doc) => !doc.deleted_at && doc.status !== "disposed")
    .map((doc) => {
      const currency = String(doc.currency || "AUD").toUpperCase();
      return {
        id: doc.$id, name: String(doc.name), type: String(doc.type), currency,
        values: values
          .filter((value) => value.asset_id === doc.$id && !value.deleted_at && !(draftId && value.draft_id === draftId))
          .map((value) => ({
            cents: Math.round(Math.abs(Number(value.original_value || value.value)) * 100),
            currency: String(value.original_currency || value.currency || currency).toUpperCase(),
            at: Date.parse(String(value.recorded_at)),
          }))
          .filter((value) => Number.isFinite(value.cents) && Number.isFinite(value.at))
          .sort((a, b) => b.at - a.at),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Midday UTC falls on the same day across Australia. Never later than now. */
const timeOf = (date: string, now = Date.now()) => Math.min(Date.parse(`${date}T12:00:00.000Z`), now);
const isBigChange = (cents: number, before: number) =>
  before > 0 ? Math.abs(cents - before) / before > BIG_CHANGE : cents !== before;

export function reviewScreenshots(shots: Screenshot[], assets: Asset[]): ReviewScreenshot[] {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const reviewed = shots.map((shot) => ({
    ...shot,
    balances: shot.balances.map((balance): ReviewBalance => {
      const asset = byId.get(balance.assetId);
      const currency = balance.currency || asset?.currency || "";
      const latest = asset?.values[0];
      const at = timeOf(balance.date);
      const alreadySaved = Boolean(asset?.values.some((value) =>
        value.cents === balance.valueCents && value.currency === currency && Math.abs(value.at - at) < DAY));
      return {
        ...balance,
        // An asset can be removed while the import is open.
        assetId: asset ? balance.assetId : "",
        previous: latest
          ? { valueCents: latest.cents, currency: latest.currency, date: new Date(latest.at).toISOString().slice(0, 10) }
          : null,
        alreadySaved,
        clash: false,
        bigChange: Boolean(latest && latest.currency === currency && isBigChange(balance.valueCents, latest.cents)),
        older: Boolean(latest && at < latest.at - DAY),
        include: Boolean(asset) && !alreadySaved,
      };
    }),
  }));

  const uses = new Map<string, number>();
  const keyOf = ({ assetId, date }: Balance) => `${assetId} ${date}`;
  const included = reviewed.flatMap((shot) => shot.balances.filter((balance) => balance.include));
  for (const balance of included) uses.set(keyOf(balance), (uses.get(keyOf(balance)) ?? 0) + 1);
  for (const balance of included) balance.clash = uses.get(keyOf(balance))! > 1;

  return reviewed.map((shot) => ({
    ...shot,
    questions: shot.balances.every((balance) => !balance.assetId) || shot.balances.some((balance) => balance.clash)
      ? ["asset"] : [],
  }));
}

export type BalanceChange = { index: number; assetId?: string; amount?: string; currency?: string; date?: string };

/** Apply the user's corrections, or explain why one cannot be used. */
export async function updateBalances(
  ctx: DraftContext, shot: Screenshot, changes: BalanceChange[]
): Promise<{ shot: Screenshot } | { error: string }> {
  const assets = changes.some((change) => change.assetId) ? await loadAssets(ctx) : [];
  const byIndex = new Map(changes.map((change) => [change.index, change]));
  const balances: Balance[] = [];
  for (const balance of shot.balances) {
    const change = byIndex.get(balance.index);
    const next = { ...balance };
    if (change?.assetId !== undefined) {
      if (change.assetId && !assets.some((asset) => asset.id === change.assetId)) return { error: "Unknown asset." };
      next.assetId = change.assetId;
      next.assetSure = true;
    }
    if (change?.amount !== undefined) {
      const cents = parseCents(change.amount);
      if (cents === null) return { error: "Enter an amount such as 1234.50." };
      next.valueCents = Math.abs(cents);
    }
    if (change?.date !== undefined) {
      const date = parseIsoDate(change.date);
      if (!date || isFuture(date)) return { error: "Choose a date that is not in the future." };
      next.date = date;
    }
    if (change?.currency) next.currency = change.currency;
    balances.push(next);
  }
  return { shot: { ...shot, balances } };
}

/** Allows for time zones ahead of the server. */
export const isFuture = (date: string) => Date.parse(date) > Date.now() + 14 * 60 * 60 * 1000;

/** Work out the records to save. Throws when an exchange rate is needed but unavailable. */
export async function prepareBalances(
  ctx: DraftContext, draftId: string, shots: ReviewScreenshot[], assets: Asset[], home: string
) {
  const rates = new Map<string, ReturnType<typeof fetchHomeCurrencyRate>>();
  const rateFor = (currency: string) => {
    if (!rates.has(currency)) rates.set(currency, fetchHomeCurrencyRate(currency, home));
    return rates.get(currency)!;
  };
  const chosen = shots.flatMap((shot) =>
    shot.balances.filter((balance) => balance.include).map((balance) => ({ shot, balance })));

  return Promise.all(chosen.map(async ({ shot, balance }) => {
    const asset = assets.find((item) => item.id === balance.assetId)!;
    const [seen, own] = await Promise.all([rateFor(balance.currency || asset.currency), rateFor(asset.currency)]);
    const homeCents = balance.valueCents * seen.rate;
    // Values are shown in the asset's own currency, so convert anything else.
    const value = centsToAmount(Math.round(homeCents / own.rate));
    // A corrected value for the same day must be the one that counts.
    const at = timeOf(balance.date);
    const sameDay = asset.values.find((saved) => saved.at >= at && saved.at - at < DAY / 2);
    return {
      // IDs come from the draft, so a balance can only ever be written once.
      id: `${shot.id}_b${balance.index}`,
      data: {
        workspace_id: ctx.workspaceId,
        draft_id: draftId,
        asset_id: asset.id,
        asset_name: asset.name,
        asset_type: asset.type,
        value,
        currency: asset.currency,
        original_value: value,
        original_currency: asset.currency,
        value_aud: centsToAmount(Math.round(homeCents)),
        fx_rate: String(own.rate),
        fx_source: own.source,
        recorded_at: new Date(sameDay ? sameDay.at + 1 : at).toISOString(),
        source: "screenshot",
        notes: "",
      },
    };
  }));
}

export async function deleteBalances(ctx: DraftContext, draftId: string) {
  const docs = await listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.ASSET_VALUES, [
    Query.equal("workspace_id", ctx.workspaceId), Query.equal("draft_id", draftId),
  ]);
  await Promise.all(docs.map((doc) =>
    ctx.databases.deleteDocument(ctx.config.databaseId, COLLECTIONS.ASSET_VALUES, doc.$id).catch((error: unknown) => {
      if (!isAppwriteError(error, 404)) throw error;
    })
  ));
}

/* ── Memory ─────────────────────────────────────────────── */

const labelKey = (institution: string, label: string) =>
  memoryKey("balance", JSON.stringify([normaliseText(institution), normaliseText(label)]));

/**
 * Pick the asset this label was saved to before. Two people can use one fund,
 * so with several candidates only a clearly similar value settles it.
 */
export async function recallAsset(
  ctx: DraftContext, institution: string, { label, valueCents }: Pick<Balance, "label" | "valueCents">, assets: Asset[]
): Promise<{ assetId: string; assetSure: boolean } | null> {
  const ids = (await recall<string[]>(ctx, labelKey(institution, label))) ?? [];
  const candidates = assets.filter((asset) => ids.includes(asset.id));
  // Without an app name, a label such as "Total balance" could be from anywhere.
  if (candidates.length === 1) return { assetId: candidates[0].id, assetSure: Boolean(institution) };
  const similar = candidates.filter(({ values }) => values[0] && !isBigChange(valueCents, values[0].cents));
  return similar.length === 1 ? { assetId: similar[0].id, assetSure: false } : null;
}

export async function rememberBalances(ctx: DraftContext, shots: ReviewScreenshot[]) {
  for (const { institution, balances } of shots) {
    for (const { label, assetId } of balances.filter((balance) => balance.assetId)) {
      const key = labelKey(institution, label);
      const others = ((await recall<string[]>(ctx, key)) ?? []).filter((id) => id !== assetId);
      await remember(ctx, key, [...others, assetId]);
    }
  }
}
