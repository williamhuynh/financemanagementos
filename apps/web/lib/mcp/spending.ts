import { Query } from "node-appwrite";
import { COLLECTIONS } from "../collection-names";
import { buildCashFlowWaterfall, isTransferCategory } from "../data";
import { accountOf, listAll, listTransactions, type Document, type DraftContext } from "../imports/store";
import { centsToAmount, parseCents, parseIsoDate } from "../imports/values";

const MAX_MONTHS = 24;

/** Every month from one to another, or null when the range is backwards or too long. */
export function monthsBetween(from: string, to: string): string[] | null {
  const position = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
  const count = position(to) - position(from) + 1;
  if (count < 1 || count > MAX_MONTHS) return null;
  return Array.from({ length: count }, (_, i) => {
    const at = position(from) + i;
    return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
  });
}

/** Both sides of transfers matched between the user's own accounts. */
async function loadTransferIds(ctx: DraftContext): Promise<Set<string>> {
  const pairs = await listAll(ctx.databases, ctx.config.databaseId, COLLECTIONS.TRANSFER_PAIRS, [
    Query.equal("workspace_id", ctx.workspaceId),
  ]);
  return new Set(pairs.flatMap((pair) => [String(pair.from_transaction_id), String(pair.to_transaction_id)]));
}

const categoryOf = (doc: Document) => String(doc.category_name || "Uncategorised");
const dateOf = (doc: Document) => parseIsoDate(String(doc.date ?? "")) ?? "";
/** Older rows may store a plain amount and give the direction separately. */
function signedCents(doc: Document): number {
  const cents = parseCents(String(doc.amount ?? "")) ?? 0;
  if (doc.direction === "debit") return -Math.abs(cents);
  return doc.direction === "credit" ? Math.abs(cents) : cents;
}

/** Income and spending by category for each month, worked out as the dashboard does. */
export async function summariseMonths(ctx: DraftContext, months: string[], currency: string) {
  const [docs, transfers] = await Promise.all([
    listTransactions(ctx, `${months[0]}-01`, `${months[months.length - 1]}-31`), loadTransferIds(ctx),
  ]);
  const transactions = docs.filter((doc) => !transfers.has(doc.$id)).map((doc) => ({
    id: doc.$id,
    description: String(doc.description ?? ""),
    date: dateOf(doc),
    accountName: accountOf(doc),
    amount: String(doc.amount ?? ""),
    currency: String(doc.currency || currency),
    direction: String(doc.direction ?? ""),
    category: categoryOf(doc),
  }));
  return months.map((month) => {
    const flow = buildCashFlowWaterfall(transactions, currency, month, []);
    return {
      month,
      income: flow.incomeTotal.toFixed(2),
      spending: flow.expenseTotal.toFixed(2),
      net: flow.netTotal.toFixed(2),
      by_category: flow.steps.filter((step) => step.kind === "expense").map((step) => ({
        category: step.label, amount: step.value.toFixed(2), transactions: step.transactions?.length ?? 0,
      })),
    };
  });
}

export type Search = {
  from: string; to: string; text?: string; account?: string; category?: string;
  direction?: "in" | "out"; limit: number;
};

export async function searchTransactions(ctx: DraftContext, search: Search) {
  const [docs, transfers] = await Promise.all([listTransactions(ctx, search.from, search.to), loadTransferIds(ctx)]);
  const same = (a: string, b?: string) => b === undefined || a.toLowerCase() === b.toLowerCase();
  const text = search.text?.toLowerCase() ?? "";
  const found = docs
    .map((doc) => ({
      transaction_id: doc.$id,
      date: dateOf(doc),
      description: String(doc.description ?? ""),
      cents: signedCents(doc),
      category: categoryOf(doc),
      account: accountOf(doc),
      currency: String(doc.currency || ""),
      transfer: transfers.has(doc.$id) || Boolean(doc.is_transfer) || isTransferCategory(categoryOf(doc)),
    }))
    .filter((row) => row.description.toLowerCase().includes(text) && same(row.account, search.account)
      && same(row.category, search.category) && (!search.direction || (search.direction === "in") === row.cents > 0))
    .sort((a, b) => b.date.localeCompare(a.date));

  const total = (rows: typeof found) => centsToAmount(rows.reduce((sum, row) => sum + row.cents, 0));
  const counted = found.filter((row) => !row.transfer);
  return {
    matches: found.length,
    shown: Math.min(found.length, search.limit),
    totals_without_transfers: {
      money_in: total(counted.filter((row) => row.cents > 0)),
      money_out: total(counted.filter((row) => row.cents < 0)),
    },
    transactions: found.slice(0, search.limit).map(({ cents, ...row }) => ({ ...row, amount: centsToAmount(cents) })),
  };
}
