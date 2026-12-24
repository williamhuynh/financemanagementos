import { decide } from "../ai/decide";
import { normaliseText } from "./duplicates";
import type { Report } from "./progress";
import { UNCATEGORISED, type ParsedRow } from "./types";

/** Above this Jev switches to a slower, less accurate mode (limit is about 32,000 bytes). */
const MAX_BATCH_BYTES = 24_000;
const MAX_BATCH_QUESTIONS = 40;
const CONCURRENCY = 4;
const EXAMPLES_PER_CATEGORY = 12;
const EXAMPLE_LENGTH = 40;

export type PastTransaction = { description: string; amountCents: number; category: string };

const groupKey = (row: { description: string; amountCents: number }) =>
  `${row.amountCents < 0 ? "out" : "in"}|${normaliseText(row.description)}`;

/**
 * What the user usually puts in each category: the most common descriptions,
 * then the newest. Numbers are dropped, as they can be account or reference numbers.
 */
export function pastExamples(past: PastTransaction[], categories: string[]): Record<string, string[]> {
  const counts = new Map(categories.map((name) => [name.toLowerCase(), new Map<string, number>()]));
  for (const { category, description, amountCents } of past) {
    const words = normaliseText(description).split(" ").filter((word) => word && !/\d/.test(word));
    const seen = counts.get(category.toLowerCase());
    if (!seen || words.length === 0) continue;
    const example = words.join(" ").slice(0, EXAMPLE_LENGTH).trim() + (amountCents > 0 ? " (money in)" : "");
    seen.set(example, (seen.get(example) ?? 0) + 1);
  }
  return Object.fromEntries(categories.flatMap((name) => {
    const examples = [...counts.get(name.toLowerCase())!].sort((a, b) => b[1] - a[1]);
    return examples.length ? [[name, examples.slice(0, EXAMPLES_PER_CATEGORY).map(([text]) => text)]] : [];
  }));
}

/** Fill in categories: from the file, then past choices (newest first), then Jev. */
export async function categorise(
  rows: ParsedRow[],
  categories: string[],
  past: PastTransaction[],
  report: Report = () => {}
): Promise<ParsedRow[]> {
  const known = new Map(categories.map((name) => [name.toLowerCase(), name]));
  const history = new Map<string, string>();
  for (const item of past) {
    const category = known.get(item.category.toLowerCase());
    if (category && category !== UNCATEGORISED && !history.has(groupKey(item))) {
      history.set(groupKey(item), category);
    }
  }

  const certain = (row: ParsedRow) => {
    const fromFile = known.get(row.category.trim().toLowerCase());
    return fromFile && fromFile !== UNCATEGORISED ? fromFile : history.get(groupKey(row));
  };

  const unknown = new Map<string, ParsedRow>();
  for (const row of rows) {
    if (!row.invalid && row.description && !certain(row)) unknown.set(groupKey(row), row);
  }
  const choices = categories.filter((name) => name !== UNCATEGORISED);
  const chosen = await chooseCategories(unknown, choices, pastExamples(past, choices), report);

  return rows.map((row) => {
    const category = certain(row) ?? chosen.get(groupKey(row));
    return { ...row, category: category ?? UNCATEGORISED, categoryConfident: Boolean(category) };
  });
}

async function chooseCategories(
  unknown: Map<string, ParsedRow>, categories: string[], examples: Record<string, string[]>, report: Report
) {
  const chosen = new Map<string, string>();
  if (categories.length === 0) return chosen;
  const options = Object.fromEntries(categories.map((name, i) => [`c${i}`, name]));
  const bytesEach = Buffer.byteLength(JSON.stringify(options)) + 500;
  const spare = MAX_BATCH_BYTES - Buffer.byteLength(JSON.stringify(examples));
  const size = Math.max(1, Math.min(MAX_BATCH_QUESTIONS, Math.floor(spare / bytesEach)));
  const hasExamples = Object.keys(examples).length > 0;

  const entries = [...unknown];
  const batches = Array.from({ length: Math.ceil(entries.length / size) }, (_, i) =>
    entries.slice(i * size, (i + 1) * size));

  let done = 0;
  if (entries.length > 0) report({ step: "sorting", done, total: entries.length });
  const work = async () => {
    for (let batch = batches.shift(); batch; batch = batches.shift()) {
      const state = Object.fromEntries(batch.map(([, row], i) => [`t${i}`, {
        description: row.description,
        direction: row.amountCents < 0 ? "money out" : "money in",
        amount: Math.abs(row.amountCents) / 100,
      }]));
      const answers = await decide({ transactions: state, ...(hasExamples ? { past_choices: examples } : {}) }, Object.fromEntries(batch.map((_, i) => [`t${i}`, {
        instructions: hasExamples
          ? `Which of the user's budget categories fits transaction t${i}? Follow past_choices, which shows what the user has put in each category. A refund belongs in the category of the original purchase.`
          : `Which budget category best fits transaction t${i}?`,
        options,
      }])));
      batch.forEach(([key], i) => {
        const answer = answers[`t${i}`];
        if (answer) chosen.set(key, options[answer]);
      });
      done += batch.length;
      report({ step: "sorting", done, total: entries.length });
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, work));
  return chosen;
}
