/** Strict parsing of the amounts and dates that appear in bank exports. */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Parse a money string to integer cents, or null when it is not an amount. */
export function parseCents(value: string): number | null {
  let text = value.trim().toUpperCase().replace(/[\u2212\u2013]/g, "-");
  if (!text) return null;

  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  const suffix = text.match(/\s*(DR|CR)$/);
  if (suffix) {
    if (suffix[1] === "DR") negative = true;
    text = text.slice(0, -suffix[0].length);
  }
  // Only known currency markers are removed, so a reference like "AB123" is not an amount.
  text = text
    .replace(/^([+-]?)\s*(?:AUD|NZD|USD|GBP|EUR|SGD|HKD|JPY|CAD)?\s*(?:[A-Z]{0,2}\$|[£€¥])?\s*/, "$1")
    .replace(/,/g, "")
    .trim();
  if (text.endsWith("-")) text = `-${text.slice(0, -1)}`;

  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) return null;
  const cents = Math.round(Math.abs(Number(text)) * 100);
  if (text.startsWith("-")) negative = true;
  return negative && cents !== 0 ? -cents : cents;
}

export function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * Parse a date to ISO, or null. Day comes first for numeric dates (Australian
 * banks). Unlike `new Date()`, this never guesses at an unfamiliar format.
 */
export function parseIsoDate(value: string): string | null {
  // Drop a trailing time, e.g. "09-03-2025 02:03:04" or "2024-08-07T01:25:10Z".
  const text = value.trim().replace(/[T\s]+\d{1,2}:\d{2}.*$/, "");

  let match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (match) return toIso(Number(match[1]), Number(match[2]), Number(match[3]));

  match = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (match) return toIso(Number(match[1]), Number(match[2]), Number(match[3]));

  match = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/);
  if (match) return toIso(fullYear(match[3]), Number(match[2]), Number(match[1]));

  match = text.match(/^(?:[A-Za-z]{3,9},?\s+)?(\d{1,2})[\s-]([A-Za-z]{3,9})[\s,-]+(\d{4}|\d{2})$/);
  if (match) {
    const month = MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1;
    return month ? toIso(fullYear(match[3]), month, Number(match[1])) : null;
  }
  return null;
}

function fullYear(value: string) {
  return value.length === 2 ? 2000 + Number(value) : Number(value);
}

function toIso(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  const real =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real && year >= 1970 && year <= 2100 ? date.toISOString().slice(0, 10) : null;
}
