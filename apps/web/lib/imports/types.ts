/** Shared shapes for the catch-up import engine. Amounts are integer cents. */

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

export type QuestionKind = "account" | "sign" | "columns";
