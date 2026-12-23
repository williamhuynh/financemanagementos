/** Shared shapes for the catch-up import engine. Amounts are integer cents. */

export const UNCATEGORISED = "Uncategorised";

export const COLUMN_TYPES = [
  "ignore", "date", "description", "amount", "debit",
  "credit", "account", "category", "currency", "balance",
] as const;

export type ColumnType = (typeof COLUMN_TYPES)[number];

export type ColumnMapping = {
  columns: Record<string, ColumnType>;
  /** True when the file writes money out as a positive amount. */
  invertAmount: boolean;
};

/** One row read from a file, before it is compared with saved transactions. */
export type ParsedRow = {
  /** Position in the file. Part of the stable transaction ID, so never renumber. */
  index: number;
  date: string;
  description: string;
  amountCents: number;
  balanceCents?: number | null;
  currency?: string;
  category: string;
  categoryConfident: boolean;
  /** Set when the date or amount could not be read. The row is shown, never saved. */
  invalid?: string;
  /** The user's explicit choice, which wins over duplicate detection. */
  includeOverride?: boolean;
};

export type RowState = "new" | "duplicate" | "possible_duplicate" | "invalid";

export type ReviewRow = ParsedRow & { state: RowState; include: boolean };

export type BalanceCheck = "ok" | "mismatch" | "unavailable";

/** One balance read from a screenshot. */
export type Balance = {
  /** Position in the screenshot. Part of the stable record ID, so never renumber. */
  index: number;
  label: string;
  /** Always positive: the asset's type says whether it is owed. */
  valueCents: number;
  /** Set only when the screenshot states a currency, otherwise the asset's own is used. */
  currency: string;
  date: string;
  /** Empty when it matches nothing, or the user chose not to save it. */
  assetId: string;
  assetSure: boolean;
};

export type Screenshot = { id: string; fileName: string; institution: string; balances: Balance[] };

export type QuestionKind = "account" | "sign" | "columns" | "asset";
