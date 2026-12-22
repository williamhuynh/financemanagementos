import Papa from "papaparse";
import { normaliseText } from "./duplicates";
import { parseCents, parseIsoDate } from "./values";

/** A file or sheet as plain text cells. */
export type Sheet = { name: string; cells: string[][] };

export type Table = {
  sheet: string;
  headers: string[];
  hasHeader: boolean;
  rows: string[][];
  /** Names of other sheets that also held data and were not used. */
  ignoredSheets: string[];
};

const HEADER_WORDS =
  /\b(date|description|narration|narrative|details|memo|particulars|merchant|payee|amount|debit|credit|withdrawals?|deposits?|balance|account|category|currency|reference|type)\b/;

/** How far down to look for the table, past titles and account details. */
const MAX_PREAMBLE_ROWS = 40;

export function readCsv(text: string): Sheet[] {
  const { data } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), { skipEmptyLines: "greedy" });
  return [{ name: "", cells: data.map((row) => row.map((cell) => String(cell).trim())) }];
}

/** Server only: the reader needs Node's zip support. */
export async function readXlsx(input: Buffer): Promise<Sheet[]> {
  const { default: readExcelFile } = await import("read-excel-file/node");
  const sheets = await readExcelFile(input);
  return sheets.map(({ sheet, data }) => ({
    name: sheet,
    cells: data.map((row) => row.map(cellText)),
  }));
}

function cellText(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  // Spreadsheet arithmetic leaves noise such as 34.650000000000006.
  if (typeof cell === "number") return String(Number(cell.toFixed(6)));
  return String(cell).trim();
}

const isDate = (cell: string) => parseIsoDate(cell) !== null;
const isAmount = (cell: string) => parseCents(cell) !== null;
const isDataRow = (row: string[]) =>
  row.some(isDate) && row.some((cell) => !isDate(cell) && isAmount(cell));

function isHeaderRow(row: string[]) {
  if (row.some((cell) => isDate(cell) || isAmount(cell))) return false;
  const matches = row.filter((cell) => HEADER_WORDS.test(normaliseText(cell)));
  return matches.length >= 2 && matches.some((cell) => /\bdate\b/.test(normaliseText(cell)));
}

function findTable(sheet: Sheet): Omit<Table, "ignoredSheets"> | null {
  const top = sheet.cells.slice(0, MAX_PREAMBLE_ROWS);
  const headerAt = top.findIndex(isHeaderRow);
  const dataAt = top.findIndex(isDataRow);
  // A header wins even below a data-like line, such as "Statement date, 01/07/2024, 500.00".
  const hasHeader = headerAt !== -1;
  if (!hasHeader && dataAt === -1) return null;

  const rows = sheet.cells
    .slice(hasHeader ? headerAt + 1 : dataAt)
    .filter((row) => row.some(Boolean));
  if (rows.length === 0) return null;

  const width = Math.max(...rows.map((row) => row.length), hasHeader ? sheet.cells[headerAt].length : 0);
  const names = hasHeader ? sheet.cells[headerAt] : [];
  const used = new Set<string>();
  const headers = Array.from({ length: width }, (_, index) => {
    const base = names[index] || `Column ${index + 1}`;
    let name = base;
    for (let copy = 2; used.has(name); copy += 1) name = `${base} (${copy})`;
    used.add(name);
    return name;
  });
  return { sheet: sheet.name, headers, hasHeader, rows };
}

/** Prefer a sheet of bank transactions over trades, dividends and summaries. */
function sheetScore(table: Omit<Table, "ignoredSheets">) {
  const headers = table.headers.map(normaliseText);
  const has = (pattern: RegExp) => headers.some((header) => pattern.test(header));
  let score = 0;
  if (/transaction|statement|activity/i.test(table.sheet)) score += 4;
  if (has(/^balance$/)) score += 3;
  if (has(/^(amount|debit|credit)$/)) score += 2;
  if (has(/^(units|quantity|symbol|effective price|dividend per share)$/)) score -= 5;
  return score;
}

export function findBestTable(sheets: Sheet[]): Table | null {
  const tables = sheets.map(findTable).filter((table) => table !== null);
  if (tables.length === 0) return null;
  const best = tables.reduce((a, b) => (sheetScore(b) > sheetScore(a) ? b : a));
  return {
    ...best,
    ignoredSheets: sheets
      .filter((sheet) => sheet.name !== best.sheet && sheet.cells.some((row) => row.some(Boolean)))
      .map((sheet) => sheet.name),
  };
}
