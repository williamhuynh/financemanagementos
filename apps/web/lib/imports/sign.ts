import type { PastTransaction } from "./categorise";
import { normaliseText } from "./duplicates";
import type { ParsedRow } from "./types";

/** Whether a source of evidence agrees with the amounts as read, or says they are backwards. */
export type SignVote = "same" | "reversed" | null;

type Evidence = {
  /** What the user last chose for this account. */
  setting: SignVote;
  /** What the same descriptions did in saved transactions. */
  history: SignVote;
  /** The file states the direction itself: separate in and out columns, or a running balance. */
  fromFile: "columns" | "balance" | null;
};

const MIN_VOTES = 3;
const MIN_AGREEMENT = 0.8;

/** Reference numbers change every time, so compare only the words. */
const wordsOf = (description: string) =>
  normaliseText(description).split(" ").filter((word) => !/\d/.test(word)).join(" ");

/**
 * Compare with saved transactions: a shop that has always been spending should
 * be spending here too. Each description votes once, and ones that go both ways
 * do not vote.
 */
export function historyVote(rows: ParsedRow[], past: PastTransaction[]): SignVote {
  const directions = (items: { description: string; amountCents: number }[]) => {
    const seen = new Map<string, number>();
    for (const { description, amountCents } of items) {
      const words = wordsOf(description);
      if (!words || amountCents === 0) continue;
      const direction = Math.sign(amountCents);
      seen.set(words, (seen.get(words) ?? direction) === direction ? direction : 0);
    }
    return seen;
  };
  const known = directions(past);
  let same = 0;
  let reversed = 0;
  for (const [words, direction] of directions(rows.filter((row) => !row.invalid))) {
    const before = known.get(words);
    if (!before || !direction) continue;
    if (before === direction) same += 1;
    else reversed += 1;
  }
  const votes = same + reversed;
  if (votes < MIN_VOTES) return null;
  if (same / votes >= MIN_AGREEMENT) return "same";
  return reversed / votes >= MIN_AGREEMENT ? "reversed" : null;
}

/** Weigh the evidence. Where it conflicts, or there is none, the user is asked. */
export function resolveSign(rows: ParsedRow[], { setting, history, fromFile }: Evidence): { flip: boolean; ask: boolean } {
  const keep = { flip: false, ask: false };
  const ask = { flip: false, ask: true };
  if (setting && history && setting !== history) return ask;
  if (setting) return { flip: setting === "reversed", ask: false };
  if (history === "same") return keep;
  if (history === "reversed") return fromFile ? ask : { flip: true, ask: false };
  if (fromFile === "columns") return keep;
  const amounts = rows.filter((row) => !row.invalid && row.amountCents !== 0);
  if (amounts.length === 0) return keep;
  const spending = amounts.filter((row) => row.amountCents < 0).length / amounts.length;
  // A balance on a card may be the amount owed, which rises with spending.
  if (fromFile === "balance") return spending < 0.4 ? ask : keep;
  // Nothing to check against, so accept only what looks like ordinary spending.
  return amounts.length >= 5 && spending >= 0.8 ? keep : ask;
}

/** Swap money in and money out. Categories depend on direction, so they are cleared. */
export const flipRows = (rows: ParsedRow[]): ParsedRow[] =>
  rows.map((row) => ({ ...row, amountCents: row.amountCents === 0 ? 0 : -row.amountCents, category: "", categoryConfident: false }));
