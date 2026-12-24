import { categorise, type PastTransaction } from "./categorise";
import { fileNameHint, matchAccount, type AccountMatch } from "./match-account";
import {
  buildRows, checkRunningBalance, inferMapping, isUsableMapping, layoutFingerprint, withDetectedSign,
} from "./layout";
import type { Report } from "./progress";
import { Problem } from "../problem";
import { flipRows, historyVote, resolveSign, type SignVote } from "./sign";
import { askForMapping, readPdfText, readStatement, StatementTooSlowError } from "./statement";
import {
  loadCategories, loadRecent, loadStored, makeHint, recallAccounts, recallMapping, recallSign,
  type DraftContext, type DraftFile,
} from "./store";
import { findBestTable, readCsv, readXlsx, type Table } from "./table";
import type { ColumnMapping, ParsedRow, QuestionKind } from "./types";

export const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 5000;

/** A problem with the file that the user can act on. The message is shown to them. */
export class ImportFileError extends Problem {
  constructor(message: string) {
    super(message, 422);
  }
}

export type Reading = Pick<DraftFile, "fingerprint" | "mapping" | "balanceCheck" | "questions" | "warnings" | "sample" | "rows"> & {
  accountHint: string;
};

export async function processFile(
  ctx: DraftContext, fileName: string, input: Buffer,
  chosen: { columns?: ColumnMapping["columns"]; match?: AccountMatch; check?: (reading: Reading) => void } = {},
  report: Report = () => {}
): Promise<Omit<DraftFile, "id">> {
  const fileType = detectType(input);
  if (input.length > MAX_FILE_BYTES) throw new ImportFileError("This file is over 4 MB. Export a shorter period.");

  report({ step: "reading" });
  const reading = fileType === "pdf"
    ? await readPdf(input, report)
    : await readTable(ctx, await loadTable(fileType, input), chosen.columns);
  if (reading.rows.length > MAX_ROWS) {
    throw new ImportFileError(`This file has more than ${MAX_ROWS} rows. Export a shorter period.`);
  }

  chosen.check?.(reading);

  report({ step: "matching" });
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
  // Settle the direction from history first, since matching compares amounts.
  const settled = settleSign({ ...details, signFrom: "detected" }, recent.history, null);
  const matching = chosen.match ? Promise.resolve(chosen.match) : matchAccount({
    rows: settled.rows, stored, accounts: recent.accounts, fileName, accountHint,
    rememberedStrong: remembered.filter((_, i) => hints[i].strong),
    rememberedWeak: remembered.filter((_, i) => !hints[i].strong).flat(),
  });
  let file = settled;
  if (file.mapping) {
    const setting = await recallSign(ctx, (await matching)?.account.name ?? "", file);
    if (setting) file = settleSign(file, recent.history, setting);
  }
  // Reading a PDF takes longest, and has no saved setting, so these overlap.
  const [match, rows] = await Promise.all([matching, categorise(file.rows, categories, recent.past, report)]);

  return {
    ...file,
    fileName: fileName.slice(0, 160),
    fileType,
    hints,
    rows,
    account: match?.account.name ?? "",
    owner: match?.account.owner ?? "Joint",
    accountSure: match?.sure ?? false,
    questions: match ? file.questions : [...file.questions, "account"],
  };
}

type Signed = Pick<DraftFile, "rows" | "mapping" | "questions" | "balanceCheck" | "signFrom">;

/** Swap money in and money out for the whole file. */
export function flipFile<T extends Signed>(file: T): T {
  return {
    ...file,
    rows: flipRows(file.rows),
    mapping: file.mapping && { ...file.mapping, invertAmount: !file.mapping.invertAmount },
  };
}

/** Decide which way amounts go, adding or clearing the question as needed. */
export function settleSign<T extends Signed>(file: T, saved: PastTransaction[], setting: SignVote): T {
  const usesAmount = !file.mapping || Object.values(file.mapping.columns).includes("amount");
  const { flip, ask } = resolveSign(file.rows, {
    // Separate in and out columns leave nothing for a setting to say.
    setting: usesAmount ? setting : null,
    history: historyVote(file.rows, saved),
    fromFile: !usesAmount ? "columns" : file.balanceCheck === "ok" ? "balance" : null,
  });
  const others = file.questions.filter((question) => question !== "sign");
  const questions: QuestionKind[] = ask ? ["sign", ...others] : others;
  const signFrom = setting && !ask ? "account" : "detected";
  return { ...(flip ? flipFile(file) : file), questions, signFrom };
}

export function dateRange(rows: ParsedRow[]): [string, string] | null {
  const dates = rows.filter((row) => !row.invalid).map((row) => row.date).sort();
  return dates.length ? [dates[0], dates[dates.length - 1]] : null;
}

async function loadStoredFor(ctx: DraftContext, rows: ParsedRow[]) {
  const range = dateRange(rows);
  return range ? loadStored(ctx, ...range) : [];
}

/** Phones can rename a download or drop its extension, so go by what is inside. */
function detectType(input: Buffer): DraftFile["fileType"] {
  const start = input.subarray(0, 1024);
  if (start.includes("%PDF-")) return "pdf";
  if (start.toString("latin1", 0, 4) === "PK\x03\x04") return "xlsx";
  if (start.toString("hex", 0, 4) === "d0cf11e0") {
    throw new ImportFileError("This is an older Excel file. Save it as .xlsx or CSV and try again.");
  }
  // Text never contains a zero byte, but almost every other kind of file does.
  if (start.includes(0)) throw new ImportFileError("Use a CSV, Excel (.xlsx) or PDF file, or a screenshot.");
  return "csv";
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

async function readTable(ctx: DraftContext, table: Table, chosen?: ColumnMapping["columns"]): Promise<Reading> {
  const fingerprint = layoutFingerprint(table);
  const remembered = chosen ? null : await recallMapping(ctx, fingerprint);
  const known = chosen ?? (remembered && fitColumns(remembered.columns, table));
  // Only the columns are reused: direction is settled per account, in settleSign.
  const mapping =
    (known && withDetectedSign(table, { columns: known, invertAmount: false })) ??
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
    questions: [],
    // The columns can still be corrected, so keep enough to show them.
    sample,
    accountHint: [...accounts][0] ?? "",
  };
}

/** Line remembered columns up with this file's headers, whatever their case. */
function fitColumns(columns: ColumnMapping["columns"], table: Table): ColumnMapping["columns"] {
  const byName = new Map(Object.entries(columns).map(([header, type]) => [header.toLowerCase(), type]));
  return Object.fromEntries(table.headers.map((h) => [h, byName.get(h.toLowerCase()) ?? "ignore"]));
}

async function suggestMapping(table: Table) {
  const suggested = await askForMapping(table);
  return suggested && withDetectedSign(table, suggested);
}

async function readPdf(input: Buffer, report: Report): Promise<Reading> {
  let text: string;
  try {
    text = await readPdfText(input);
  } catch (error) {
    console.error("PDF could not be read:", error instanceof Error ? error.message : "unknown error");
    throw new ImportFileError("This PDF could not be opened. If it has a password, remove it first.");
  }
  if (!text.trim()) throw new ImportFileError("This PDF is a scan with no readable text. Try a CSV export.");

  const { rows, accountHint, balanceCheck } = await readStatement(text, report).catch((error) => {
    console.error("Statement reading failed:", error instanceof Error ? error.message : "unknown error");
    throw new ImportFileError(error instanceof StatementTooSlowError
      ? "This statement took too long to read. Export a shorter period, or use a CSV export."
      : "This statement could not be read. Try again, or use a CSV export.");
  });
  if (rows.length === 0) throw new ImportFileError("No transactions were found in this file.");
  return { fingerprint: "", mapping: null, questions: [], warnings: [], sample: null, rows, accountHint, balanceCheck };
}
