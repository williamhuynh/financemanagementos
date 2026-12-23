/** Rows are copied out at a limited speed, so a long statement is read in parts of about this many lines. */
export const PART_LINES = 70;

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
const YEAR = "(?:19|20)\\d\\d";
const DATE = new RegExp(
  `^\\s*(?:\\d{1,2}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?|${YEAR}-\\d\\d-\\d\\d|\\d{1,2}[ -]?${MONTH}(?:[ -]\\d{2,4})?|${MONTH} \\d{1,2}(?:,? \\d{4})?)(?=\\s|$)`,
  "i"
);
const HAS_YEAR = new RegExp(`${YEAR}|[/.-]\\d{1,2}[/.-]\\d{2}\\s*$`);
const ENDS_WITH_AMOUNT = /\d\.\d\d\)?\s*(?:cr|dr|[+-])?\s*$/i;

export type SplitStatement = { heading: string; parts: string[] };

/**
 * Cut a statement's text into parts, only ever between two transactions. Text
 * whose transactions cannot be told apart stays whole.
 */
export function splitStatement(text: string, size = PART_LINES): SplitStatement {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const whole = { heading: "", parts: [text] };
  if (lines.length <= size * 1.5) return whole;

  const dated = lines.flatMap((line, index) => (DATE.test(line) ? [index] : []));
  if (dated.length < 2) return whole;

  const heading = lines.slice(0, dated[0]).join("\n");
  // Later parts would have to guess the year.
  const yearKnown = HAS_YEAR.test(heading) || dated.every((index) => HAS_YEAR.test(DATE.exec(lines[index])![0]));
  if (!yearKnown) return whole;

  // Safest where the line before finished a transaction. Otherwise the date must
  // have text after it, because a wrapped description can end in a date.
  const afterAmount = dated.filter((index) => index > 0 && ENDS_WITH_AMOUNT.test(lines[index - 1]));
  const cut = (starts: number[]) => {
    const parts: string[][] = [];
    let from = 0;
    for (const index of starts) {
      if (index - from < size) continue;
      parts.push(lines.slice(from, index));
      from = index;
    }
    return [...parts, lines.slice(from)];
  };
  let sections = cut(afterAmount);
  if (sections.some((part) => part.length > size * 2)) {
    sections = cut(dated.filter((index) => lines[index].replace(DATE, "").trim()));
  }
  const parts = sections.map((part) => part.join("\n"));
  return parts.length > 1 ? { heading, parts } : whole;
}
