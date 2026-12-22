import { categorise } from "./categorise";
import { fileNameHint, matchAccount } from "./match-account";
import {
  buildRows, checkRunningBalance, inferMapping, isSignUnclear, isUsableMapping, layoutFingerprint, withDetectedSign,
} from "./layout";
import { askForMapping, readPdfText, readStatement } from "./statement";
import {
  loadCategories, loadRecent, loadStored, makeHint, recallAccounts, recallMapping,
  type DraftContext, type DraftFile,
} from "./store";
import { findBestTable, readCsv, readXlsx, type Table } from "./table";
import type { ColumnMapping, ParsedRow } from "./types";

export const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 5000;

/** A problem with the file that the user can act on. The message is shown to them. */
export class ImportFileError extends Error {}

type Reading = Pick<DraftFile, "fingerprint" | "mapping" | "balanceCheck" | "questions" | "warnings" | "sample" | "rows"> & {
  accountHint: string;
};

export async function processFile(
  ctx: DraftContext, fileName: string, input: Buffer, chosenMapping?: ColumnMapping
): Promise<Omit<DraftFile, "id">> {
  const fileType = fileName.split(".").pop()?.toLowerCase();
  if (fileType !== "csv" && fileType !== "xlsx" && fileType !== "pdf") {
    throw new ImportFileError("Use a CSV, Excel (.xlsx) or PDF file.");
  }
  if (input.length > MAX_FILE_BYTES) throw new ImportFileError("This file is over 4 MB. Export a shorter period.");

  const reading = fileType === "pdf"
    ? await readPdf(input)
    : await readTable(ctx, await loadTable(fileType, input), chosenMapping);
  if (reading.rows.length > MAX_ROWS) {
    throw new ImportFileError(`This file has more than ${MAX_ROWS} rows. Export a shorter period.`);
  }

  const { accountHint, ...details } = reading;
  const nameHint = fileNameHint(fileName);
  const hints = [
    ...(accountHint ? [makeHint("number", accountHint)] : []),
    ...(nameHint ? [makeHint("file", nameHint)] : []),
  ];
  const [recent, categories, stored, remembered] = await Promise.all([
    loadRecent(ctx),
    loadCategories(ctx),
    loadStoredFor(ctx, reading.rows),
    Promise.all(hints.map(({ key }) => recallAccounts(ctx, key))),
  ]);
  const [match, rows] = await Promise.all([
    matchAccount({
      rows: reading.rows, stored, accounts: recent.accounts, fileName, accountHint,
      rememberedStrong: remembered.filter((_, i) => hints[i].strong),
      rememberedWeak: remembered.filter((_, i) => !hints[i].strong).flat(),
    }),
    categorise(reading.rows, categories, recent.past),
  ]);

  return {
    ...details,
    fileName: fileName.slice(0, 160),
    fileType,
    hints,
    rows,
    account: match?.account.name ?? "",
    owner: match?.account.owner ?? "Joint",
    accountSure: match?.sure ?? false,
    questions: match ? details.questions : [...details.questions, "account"],
  };
}

export function dateRange(rows: ParsedRow[]): [string, string] | null {
  const dates = rows.filter((row) => !row.invalid).map((row) => row.date).sort();
  return dates.length ? [dates[0], dates[dates.length - 1]] : null;
}

async function loadStoredFor(ctx: DraftContext, rows: ParsedRow[]) {
  const range = dateRange(rows);
  return range ? loadStored(ctx, ...range) : [];
}

async function loadTable(fileType: "csv" | "xlsx", input: Buffer): Promise<Table> {
  let table: Table | null;
  try {
    table = findBestTable(fileType === "csv" ? readCsv(decodeText(input)) : await readXlsx(input));
  } catch {
    throw new ImportFileError("This file could not be opened. Try exporting it again.");
  }
  if (!table) throw new ImportFileError("No transactions were found in this file.");
  return table;
}

function decodeText(input: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch {
    return new TextDecoder("windows-1252").decode(input);
  }
}

async function readTable(ctx: DraftContext, table: Table, chosen?: ColumnMapping): Promise<Reading> {
  const fingerprint = layoutFingerprint(table);
  const remembered = chosen ? null : await recallMapping(ctx, fingerprint);
  const mapping =
    chosen ??
    (remembered && withDetectedSign(table, fitMapping(remembered, table))) ??
    inferMapping(table) ??
    (await suggestMapping(table));

  const warnings = table.ignoredSheets.length
    ? [`Read the "${table.sheet}" sheet only. Not imported: ${table.ignoredSheets.join(", ")}.`]
    : [];
  const sample = { headers: table.headers, rows: table.rows.slice(0, 4).map((row) => row.map((cell) => cell.slice(0, 80))) };
  if (!mapping || !isUsableMapping(mapping)) {
    return {
      fingerprint, mapping: null, balanceCheck: "unavailable", questions: ["columns"],
      warnings, sample, rows: [], accountHint: "",
    };
  }

  const rows = buildRows(table, mapping);
  const accountColumn = table.headers.findIndex((header) => mapping.columns[header] === "account");
  const accounts = new Set(table.rows.map((row) => row[accountColumn]).filter(Boolean));
  if (accounts.size > 1) {
    throw new ImportFileError("This file mixes several accounts. Export each account separately.");
  }
  return {
    fingerprint, mapping, warnings, rows,
    balanceCheck: checkRunningBalance(rows),
    questions: !chosen && !remembered && isSignUnclear(rows, mapping) ? ["sign"] : [],
    // The columns can still be corrected, so keep enough to show them.
    sample,
    accountHint: [...accounts][0] ?? "",
  };
}

/** Headerless layouts share generated names, so line a remembered mapping up by header. */
function fitMapping(mapping: ColumnMapping, table: Table): ColumnMapping {
  const byName = new Map(Object.entries(mapping.columns).map(([header, type]) => [header.toLowerCase(), type]));
  return {
    ...mapping,
    columns: Object.fromEntries(table.headers.map((h) => [h, byName.get(h.toLowerCase()) ?? "ignore"])),
  };
}

async function suggestMapping(table: Table) {
  const suggested = await askForMapping(table);
  return suggested && withDetectedSign(table, suggested);
}

async function readPdf(input: Buffer): Promise<Reading> {
  let text: string;
  try {
    text = await readPdfText(input);
  } catch (error) {
    console.error("PDF could not be read:", error instanceof Error ? error.message : "unknown error");
    throw new ImportFileError("This PDF could not be opened. If it has a password, remove it first.");
  }
  if (!text.trim()) throw new ImportFileError("This PDF is a scan with no readable text. Try a CSV export.");

  const { rows, accountHint, balanceCheck } = await readStatement(text).catch((error) => {
    console.error("Statement reading failed:", error instanceof Error ? error.message : "unknown error");
    throw new ImportFileError("This statement could not be read. Try again, or use a CSV export.");
  });
  if (rows.length === 0) throw new ImportFileError("No transactions were found in this file.");
  return { fingerprint: "", mapping: null, questions: [], warnings: [], sample: null, rows, accountHint, balanceCheck };
}
