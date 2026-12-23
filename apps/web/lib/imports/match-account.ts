import { createHash } from "node:crypto";
import { decide } from "../ai/decide";
import { markDuplicates, normaliseText, type SourceRows } from "./duplicates";
import type { ParsedRow } from "./types";

export type Account = { name: string; owner: string };

const MONTH =
  "(?:january|february|march|april|june|july|august|september|october|november|december|" +
  "jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec)";
const GENERIC = new Set([
  "transactions", "transaction", "export", "download", "statement", "statements", "history",
  "account", "accounts", "summary", "activity", "data", "csv", "copy", "bank",
]);

/** The lasting part of a file name: "MYBANK_Spend-1111_2024-08.csv" gives "mybank spend 1111". */
export function fileNameHint(fileName: string): string {
  const words = fileName
    .replace(/\.[a-z0-9]+$/i, "")
    .toLowerCase()
    .replace(/\(\d+\)/g, " ")
    .replace(/\d{4}[-_. ]\d{1,2}(?:[-_. ]\d{1,2})?(?!\d)/g, " ")
    .replace(/(?<!\d)\d{1,2}[-_. ]\d{1,2}[-_. ]\d{2,4}(?!\d)/g, " ")
    .replace(/(?<!\d)\d{6}-\d{6}(?!\d)|(?<!\d)(?:19|20)\d{6}(?!\d)/g, " ")
    .replace(new RegExp(`(?<![a-z])(?:${MONTH})+\\d{0,4}(?![a-z])`, "g"), " ")
    .replace(/(?<!\d)20\d{2}(?!\d)/g, " ");
  return normaliseText(words).split(" ").filter((word) => word && !GENERIC.has(word)).join(" ");
}

/** Memory keys are hashed, so account numbers are never stored in readable form. */
export function memoryKey(kind: string, value: string): string {
  return createHash("sha256").update(JSON.stringify([kind, normaliseText(value)])).digest("hex");
}

/** Accounts whose saved transactions reappear in this file. */
export function overlappingAccounts(rows: ParsedRow[], stored: SourceRows[]): string[] {
  const needed = Math.min(3, rows.filter((row) => !row.invalid).length);
  if (needed === 0) return [];
  return stored
    .filter((source) => {
      const [file] = markDuplicates([source], [{ account: source.account, rows }]);
      return file.rows.filter((row) => row.state === "duplicate").length >= needed;
    })
    .map((source) => source.account);
}

export type MatchInput = {
  rows: ParsedRow[];
  /** Accounts remembered for this file's account number or numbered file name. */
  rememberedStrong: Account[][];
  /** Accounts remembered for a file name like "cba", which several accounts may share. */
  rememberedWeak: Account[];
  stored: SourceRows[];
  accounts: Account[];
  fileName: string;
  accountHint: string;
};

/** `sure` is false when the user should glance at the match before saving. */
export type AccountMatch = { account: Account; sure: boolean };

/** A name containing an account number, such as "mybank spend 1111", identifies one account. */
export const isStrongHint = (hint: string) => /\d{3,}/.test(hint);

/**
 * Find the account a file belongs to, or null when the user should be asked.
 * The file's layout is never used: two accounts at one bank look identical.
 */
export async function matchAccount(input: MatchInput): Promise<AccountMatch | null> {
  for (const candidates of input.rememberedStrong) {
    if (candidates.length === 1) return { account: candidates[0], sure: true };
  }

  const byName = (name: string) =>
    input.accounts.find((account) => normaliseText(account.name) === normaliseText(name)) ?? null;
  const overlap = overlappingAccounts(input.rows, input.stored);
  if (overlap.length === 1) {
    const account = byName(overlap[0]);
    if (account) return { account, sure: true };
  }
  if (input.rememberedWeak.length === 1) return { account: input.rememberedWeak[0], sure: false };

  const hint = [fileNameHint(input.fileName), input.accountHint.replace(/\d(?=(?:[\s-]?\d){4})/g, "*")]
    .filter(Boolean).join(" ");
  // Sample descriptions alone say little about whose account it is, so ask instead.
  if (!hint || input.accounts.length === 0) return null;
  const { account } = await decide(
    { file: hint, sample_transactions: input.rows.slice(0, 5).map((row) => row.description) },
    {
      account: {
        instructions: "Which account was this bank export downloaded from? Choose one only if the file details clearly identify it.",
        options: Object.fromEntries(input.accounts.map((item, i) => [`a${i}`, item.name])),
      },
    }
  );
  return account ? { account: input.accounts[Number(account.slice(1))], sure: false } : null;
}
