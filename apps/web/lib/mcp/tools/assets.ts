import { z } from "zod";
import { createAsset, deleteAsset, deleteValue, listValues, updateAsset, updateValues } from "../../records/assets";
import type { ApiContext } from "../../workspace-types";
import { ToolProblem } from "../problem";
import { ADDS, amount, CHANGES, currencyCode, isoDate, READS, recordId, type AddTool } from "../tool";

/** The types offered when adding an asset in the app. */
const assetType = z.enum(["property", "liability", "other_liability", "shares", "managed_fund", "superannuation", "cash"])
  .describe("liability is a mortgage. other_liability is any other debt.");
const assetId = recordId.describe("From list_accounts_and_assets");
const name = z.string().trim().min(1).max(120);
const owner = z.string().trim().min(1).max(40);
const value = amount.describe("Such as 1234.50. Debts are positive too.");

export function addAssetTools(tool: AddTool, ctx: ApiContext) {
  tool("add_asset", "write", ADDS, {
    title: "Add an asset or debt",
    description: "Add a new asset or debt, with its first value if known. Check list_accounts_and_assets first, because it may already exist.",
    input: z.object({
      name, type: assetType,
      owner: owner.optional().describe("Joint if not given"),
      currency: currencyCode.optional().describe("The currency it is held in. The household's own if not given."),
      value: z.object({ amount: value, date: isoDate.optional().describe("Today if not given") }).optional(),
      allow_duplicate: z.boolean().default(false).describe("Only when the user wants a second asset with the same name"),
    }),
  }, async ({ value: first, allow_duplicate, ...asset }) => {
    const created = await createAsset(ctx, asset, { allowDuplicate: allow_duplicate, first });
    return {
      asset_id: created.id, name: asset.name,
      value: created.first ? { amount: created.first.value, currency: created.first.currency } : null,
    };
  });

  tool("update_asset", "write", CHANGES, {
    title: "Change an asset",
    description: "Change an asset's name, type, owner or currency, or mark it disposed when it was sold or closed. Changing the currency relabels saved values without converting them. To record a new value, use update_asset_values.",
    input: z.object({
      asset_id: assetId, name: name.optional(), type: assetType.optional(), owner: owner.optional(), currency: currencyCode.optional(),
      status: z.enum(["active", "disposed"]).optional(),
      disposed_on: isoDate.optional().describe("With status disposed. Today if not given."),
    }),
  }, async ({ asset_id, disposed_on, ...change }) => {
    if (disposed_on && change.status !== "disposed") throw new ToolProblem("Give disposed_on only with status disposed.");
    const { before, after } = await updateAsset(ctx, asset_id, {
      ...change, ...(disposed_on && { disposedAt: `${disposed_on}T12:00:00.000Z` }),
    });
    return { previous: before, now: after };
  });

  tool("delete_asset", "delete", CHANGES, {
    title: "Delete an asset",
    description: "Remove an asset and all of its saved values, as if it had never been added. If it was sold or closed, use update_asset with status disposed instead, which keeps its history. Only call this after the user confirms.",
    input: z.object({ asset_id: assetId }),
  }, async ({ asset_id }) => {
    const { asset, values } = await deleteAsset(ctx, asset_id);
    return { deleted: asset, values_deleted: values };
  });

  tool("update_asset_values", "write", CHANGES, {
    title: "Update asset values",
    description: "Save new values for assets or debts straight away. Use this for figures the user states or has confirmed. When you are unsure which asset a figure belongs to, such as from a screenshot, use propose_balances instead. A value already saved for that day is skipped.",
    input: z.object({
      values: z.array(z.object({
        asset_id: assetId, amount: value,
        date: isoDate.optional().describe("The day the value applies to. Today if not given."),
        currency: currencyCode.optional().describe("Only if the figure is not in the asset's own currency. It is converted at today's rate."),
        notes: z.string().trim().max(200).optional(),
      })).min(1).max(40),
    }),
  }, async ({ values }) => {
    const results = await updateValues(ctx, values);
    return {
      saved: results.filter((result) => !result.alreadySaved).length,
      values: results.map(({ data, date, previous, alreadySaved }) => ({
        asset_id: data.asset_id, asset: data.asset_name, amount: data.value, currency: data.currency, date,
        previous, ...(alreadySaved && { skipped: "already saved for this day" }),
      })),
    };
  });

  tool("get_asset_history", "read", READS, {
    title: "Asset history",
    description: "List the saved values of one asset or debt, newest first.",
    input: z.object({
      asset_id: assetId, from: isoDate.optional(), to: isoDate.optional(),
      limit: z.number().int().min(1).max(200).default(24),
    }),
  }, ({ asset_id, ...range }) => listValues(ctx, asset_id, range));

  tool("delete_asset_value", "delete", CHANGES, {
    title: "Delete a saved value",
    description: "Remove one saved value of an asset, such as a mistake. To correct a value, save the right one for the same day with update_asset_values. Only call this after the user confirms.",
    input: z.object({ value_id: recordId.describe("From get_asset_history") }),
  }, async ({ value_id }) => ({ deleted: await deleteValue(ctx, value_id) }));
}
