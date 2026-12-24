import { z } from "zod";
import { centsToAmount, parseCents } from "../../imports/values";
import {
  addTransactions, categoriseTransactions, deleteTransactions, describeTransaction,
} from "../../records/transactions";
import { findTransfers, matchTransfers, unmatchTransfers } from "../../records/transfers";
import type { ApiContext } from "../../workspace-types";
import { ADDS, amount, CHANGES, currencyCode, isoDate, READS, recordId, type AddTool } from "../tool";

export function addTransactionTools(tool: AddTool, ctx: ApiContext) {
  tool("add_transactions", "write", ADDS, {
    title: "Add transactions",
    description: "Save transactions the user tells you about, cash or not. For cash, use the account \"Cash\". Not for bank exports: those go through the Import page. A row that is already saved is skipped, so it is safe to call again after an error.",
    input: z.object({
      transactions: z.array(z.object({
        date: isoDate,
        amount: amount.describe("Negative for money out, positive for money in"),
        description: z.string().trim().min(1).max(200),
        account: z.string().trim().min(1).max(120).describe("\"Cash\", or an account name from list_accounts_and_assets"),
        category: z.string().trim().min(1).max(80).optional().describe("A category name from list_accounts_and_assets. Without one it is saved as Uncategorised."),
        notes: z.string().trim().max(200).optional(),
        currency: currencyCode.optional().describe("Only if it is not the user's home currency"),
      })).min(1).max(50),
      new_account: z.boolean().default(false).describe("Allow account names that do not exist yet. Only if the user wants a new account."),
      allow_duplicates: z.boolean().default(false).describe("Save rows that match saved ones. Only if the user says they are separate."),
    }),
  }, async ({ transactions, new_account, allow_duplicates }) => {
    const { added, skipped } = await addTransactions(
      ctx, transactions.map(({ amount: given, ...row }) => ({ ...row, amountCents: parseCents(given) ?? 0 })),
      { newAccount: new_account, allowDuplicates: allow_duplicates });
    return {
      added: added.map((doc) => describeTransaction(ctx, doc)),
      skipped_already_saved: skipped.map(({ date, amountCents, description, account }) => ({
        date, amount: centsToAmount(amountCents), description, account,
      })),
    };
  });

  tool("update_transactions", "write", CHANGES, {
    title: "Categorise transactions",
    description: "Set the category of saved transactions. The category \"Transfer\" leaves them out of income and spending. If both sides of a transfer are saved, use match_transfers instead. Returns the categories they had before, so the change can be put back.",
    input: z.object({
      transaction_ids: z.array(recordId).min(1).max(100).describe("From search_transactions"),
      category: z.string().trim().min(1).max(80).describe("A category name from list_accounts_and_assets"),
    }),
  }, async ({ transaction_ids, category: wanted }) => {
    const { category, before } = await categoriseTransactions(ctx, transaction_ids, wanted);
    return {
      updated: before.length, category,
      before: before.map((doc) => {
        const { transaction_id, description, category: previous } = describeTransaction(ctx, doc);
        return { transaction_id, description, category: previous };
      }),
    };
  });

  tool("delete_transactions", "delete", CHANGES, {
    title: "Delete transactions",
    description: "Permanently delete saved transactions. Show the user exactly which ones and get their yes first. Returns the deleted rows. To remove a whole import, use undo_import or delete_import.",
    input: z.object({ transaction_ids: z.array(recordId).min(1).max(50).describe("From search_transactions") }),
  }, async ({ transaction_ids }) => ({
    deleted: (await deleteTransactions(ctx, transaction_ids)).map((doc) => describeTransaction(ctx, doc)),
  }));

  tool("find_transfers", "read", READS, {
    title: "Find transfers",
    description: "Suggest money that moved between the user's own accounts, such as credit card repayments or pay moved to another account. Unmatched transfers are counted as income or spending. Suggestions have the same amount within 5 days. Those marked ambiguous had more than one possible match, so check them with the user. Also lists transfers already matched.",
    input: z.object({ from: isoDate, to: isoDate.describe("Up to a year after from") }),
  }, ({ from, to }) => findTransfers(ctx, from, to));

  tool("match_transfers", "write", CHANGES, {
    title: "Match transfers",
    description: "Mark pairs of transactions as transfers between the user's own accounts, which leaves both sides out of income and spending. Show the user the pairs and get their yes first.",
    input: z.object({
      pairs: z.array(z.object({
        from_transaction_id: recordId.describe("The money out"), to_transaction_id: recordId.describe("The money in"),
      })).min(1).max(50),
    }),
  }, async ({ pairs }) => ({
    matched: (await matchTransfers(ctx, pairs.map((pair) => ({ fromId: pair.from_transaction_id, toId: pair.to_transaction_id }))))
      .map(({ pairId, fromId, toId, isNew }) => ({
        pair_id: pairId, from_transaction_id: fromId, to_transaction_id: toId, already_matched: !isNew,
      })),
  }));

  tool("unmatch_transfers", "delete", CHANGES, {
    title: "Unmatch transfers",
    description: "Undo transfer matches. The transactions stay, and count as income or spending again.",
    input: z.object({ pair_ids: z.array(recordId).min(1).max(50).describe("From find_transfers or match_transfers") }),
  }, async ({ pair_ids }) => ({
    unmatched: (await unmatchTransfers(ctx, pair_ids)).map((pair) => ({
      pair_id: pair.$id, from_transaction_id: pair.from_transaction_id, to_transaction_id: pair.to_transaction_id,
    })),
  }));
}
