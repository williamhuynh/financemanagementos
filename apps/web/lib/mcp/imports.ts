import { loadAssets, recallAsset, updateBalances, type ReviewBalance } from "../imports/balances";
import { UNCATEGORISED } from "../imports/types";
import { processFile, type Reading } from "../imports/process-file";
import { reviewDraft } from "../imports/review";
import {
  addDraftFile, addScreenshot, createDraft, findLastSaved, findOpenDraft, hasDraftFile, loadCategories, loadDraftContents, loadRecent,
  saveScreenshot, uploadId, type DraftContext,
} from "../imports/store";
import type { ApiContext } from "../workspace-types";
import type { Balance, QuestionKind, ReviewRow } from "../imports/types";
import { centsToAmount, parseCents } from "../imports/values";
import { ToolProblem } from "./problem";

const QUESTIONS: Record<QuestionKind, string> = {
  account: "Which account is this file for?",
  sign: "Are positive amounts in this file money in or money out?",
  columns: "The columns could not be read. The user must choose them on the Import page in Tandemly.",
  asset: "Which asset does each balance belong to? Each asset can have one balance per day.",
};

const needsCheck = (row: ReviewRow) =>
  row.state === "possible_duplicate" || row.state === "invalid" || (row.include && row.category === UNCATEGORISED);

const showRow = (row: ReviewRow) => ({
  index: row.index,
  date: row.date,
  description: row.description,
  amount: centsToAmount(row.amountCents),
  category: row.category,
  status: row.state,
  will_be_saved: row.include,
  ...(row.invalid ? { problem: row.invalid } : {}),
});

const showBalance = (balance: ReviewBalance, assets: Map<string, { name: string; currency: string }>) => ({
  index: balance.index,
  label: balance.label,
  amount: centsToAmount(balance.valueCents),
  currency: balance.currency || assets.get(balance.assetId)?.currency || "unknown",
  date: balance.date,
  asset_id: balance.assetId || null,
  asset: assets.get(balance.assetId)?.name ?? null,
  previous: balance.previous && {
    amount: centsToAmount(balance.previous.valueCents), currency: balance.previous.currency, date: balance.previous.date,
  },
  will_be_saved: balance.include,
  ...(balance.alreadySaved ? { note: "Already saved" } : {}),
  ...(balance.clash ? { problem: "Another balance here is for the same asset and day" } : {}),
  ...(balance.bigChange ? { check: "More than 25% different from the last value" } : {}),
  ...(balance.older ? { note: "Older than the asset's latest value, so it only fills in history" } : {}),
});

export type RowPage = { fileId: string; show: "needs_check" | "all"; offset: number };
const ROWS_PER_PAGE = 100;

/** The unfinished import as a connected app sees it: a summary, plus one page of a file's rows on request. */
export async function describeImport(ctx: DraftContext, page?: RowPage) {
  const draft = await findOpenDraft(ctx);
  if (!draft) {
    const last = await findLastSaved(ctx);
    return { import: null, last_saved_import_id: last?.id ?? null };
  }
  const [{ review }, categories, { accounts }] = await Promise.all([
    reviewDraft(ctx, draft), loadCategories(ctx), loadRecent(ctx),
  ]);
  const assets = new Map(review.assets.map((asset) => [asset.id, asset]));
  const chosen = page && review.files.find((file) => file.id === page.fileId);
  if (page && !chosen) throw new ToolProblem("That file is not in this import.");
  const rows = chosen ? chosen.rows.filter((row) => page.show === "all" || needsCheck(row)) : [];

  return {
    import: {
      id: draft.id,
      status: draft.status === "committing" ? "partly saved: call save_import again to finish" : "waiting for approval",
      transactions_to_save: review.saveCount,
      balances_to_save: review.balanceCount,
      approval: review.approval,
    },
    files: review.files.map((file) => {
      const saving = file.rows.filter((row) => row.include);
      const dates = saving.map((row) => row.date).sort();
      const sum = (keep: (cents: number) => boolean) =>
        centsToAmount(saving.reduce((total, row) => total + (keep(row.amountCents) ? row.amountCents : 0), 0));
      const count = (state: ReviewRow["state"]) => file.rows.filter((row) => row.state === state).length;
      return {
        file_id: file.id,
        name: file.fileName,
        account: file.account || null,
        account_is_a_guess: Boolean(file.account) && !file.accountSure,
        owner: file.owner,
        questions: file.questions.map((question) => QUESTIONS[question]),
        warnings: file.warnings,
        statement_balance_check: file.balanceCheck,
        to_save: {
          transactions: saving.length, from: dates[0] ?? null, to: dates[dates.length - 1] ?? null,
          money_in: sum((cents) => cents > 0), money_out: sum((cents) => cents < 0),
        },
        already_saved: count("duplicate"),
        possible_duplicates: count("possible_duplicate"),
        unreadable: count("invalid"),
        uncategorised: saving.filter((row) => row.category === UNCATEGORISED).length,
      };
    }),
    balances: review.screenshots.map((shot) => ({
      file_id: shot.id,
      source: shot.institution || shot.fileName,
      questions: shot.questions.map((question) => QUESTIONS[question]),
      balances: shot.balances.map((balance) => showBalance(balance, assets)),
    })),
    ...(chosen ? {
      rows: {
        file_id: chosen.id, total: rows.length, offset: page!.offset,
        items: rows.slice(page!.offset, page!.offset + ROWS_PER_PAGE).map(showRow),
      },
    } : {}),
    known_accounts: accounts.map(({ name, owner }) => ({ name, owner })),
    categories,
  };
}

export type Proposal = {
  source: string;
  balances: { label: string; amount: string; date: string; currency?: string; asset_id?: string }[];
};

/** The import to add to. One that is partly saved must be finished first. */
async function openOrStartDraft(ctx: DraftContext) {
  const draft = (await findOpenDraft(ctx)) ?? (await createDraft(ctx));
  if (draft.status !== "open") throw new ToolProblem("An import is partly saved. Finish it with save_import first.");
  return draft;
}

/** Put balances into the import for review. Nothing reaches the user's assets until they approve it. */
export async function proposeBalances(ctx: DraftContext, { source, balances }: Proposal) {
  const assets = await loadAssets(ctx);
  const blank = balances.map(({ label }, index): Balance => ({
    index, label, valueCents: 0, currency: "", date: "", assetId: "", assetSure: false,
  }));
  // The same checks as when the user edits a balance in the app.
  const checked = await updateBalances(ctx, { id: "", fileName: "", institution: source, balances: blank },
    balances.map(({ amount, date, currency, asset_id }, index) => ({ index, amount, date, currency, assetId: asset_id })));
  if ("error" in checked) throw new ToolProblem(checked.error);
  const read = await Promise.all(checked.shot.balances.map(async (balance) =>
    balance.assetId
      ? { ...balance, assetSure: false }
      : { ...balance, ...(await recallAsset(ctx, source, balance, assets)) }));

  const draft = await openOrStartDraft(ctx);
  // A repeated call must not add the same balances twice.
  const { screenshots } = await loadDraftContents(ctx, draft.id);
  const key = (institution: string, items: Balance[]) =>
    JSON.stringify([institution, items.map(({ label, valueCents, currency, date }) => [label, valueCents, currency, date])]);
  const existing = screenshots.find((shot) => key(shot.institution, shot.balances) === key(source, read));
  if (existing) {
    await saveScreenshot(ctx, {
      ...existing, balances: existing.balances.map((balance, i) => (read[i].assetId ? read[i] : balance)),
    });
  } else {
    await addScreenshot(ctx, draft.id, { fileName: `From a connected app: ${source}`.slice(0, 160), institution: source, balances: read });
  }
  return describeImport(ctx);
}

export type FileText = {
  file_name: string; text: string; row_count: number;
  net_total?: string; opening_balance?: string; closing_balance?: string;
};

/**
 * The app copied this text out of a file, and could have skipped a row or changed
 * a figure. Refuse it unless the figures agree with something else in the file.
 * Which way the amounts go is settled later, so only the size of a total counts.
 */
function checkCopy({ row_count, net_total, opening_balance, closing_balance }: FileText) {
  const cents = (name: string, value: string) => {
    const parsed = parseCents(value);
    if (parsed === null) throw new ToolProblem(`${name} is not an amount.`);
    return parsed;
  };
  return ({ rows, mapping, balanceCheck }: Reading) => {
    if (!mapping) {
      throw new ToolProblem("The columns could not be read. Send it again with the headings Date, Description and Amount, and money out negative.");
    }
    const readable = rows.filter((row) => !row.invalid);
    if (!readable.length) throw new ToolProblem("No transactions could be read. Check the dates and amounts.");
    if (row_count !== rows.length && row_count !== readable.length) {
      throw new ToolProblem("The number of rows that arrived is not row_count, so some may be missing or repeated. Compare the text with the file and send all of it again. Do not change row_count to fit.");
    }
    if (balanceCheck === "ok") return;

    const moved = Math.abs(readable.reduce((sum, row) => sum + row.amountCents, 0));
    const matches = (total: number) => Math.abs(total) === moved;
    const wrong = "so a row or amount may have been copied wrongly. Compare each row with the file and send it again. Do not change the figures to fit. If it still fails, ask the user to add the file on the Import page.";
    if (opening_balance !== undefined && closing_balance !== undefined) {
      if (!matches(cents("closing_balance", closing_balance) - cents("opening_balance", opening_balance))) {
        throw new ToolProblem(`The transactions do not add up to the change between the opening and closing balance, ${wrong}`);
      }
    } else if (net_total !== undefined) {
      if (!matches(cents("net_total", net_total))) throw new ToolProblem(`The transactions do not add up to net_total, ${wrong}`);
    } else if (balanceCheck === "mismatch") {
      throw new ToolProblem(`The Balance column does not follow from the amounts, ${wrong}`);
    } else {
      throw new ToolProblem("This cannot be checked. Send the opening_balance and closing_balance printed in the file. If it shows none, work out net_total from the file.");
    }
  };
}

/** Put a bank export into the import for review, read just as the Import page reads a file. */
export async function addFileText(ctx: DraftContext & Pick<ApiContext, "source">, file: FileText) {
  const input = Buffer.from(file.text);
  const existing = await findOpenDraft(ctx);
  if (!existing || !(await hasDraftFile(ctx, uploadId(existing.id, input)))) {
    if (existing && existing.status !== "open") await openOrStartDraft(ctx);
    const read = await processFile(ctx, file.file_name, input, { check: checkCopy(file) });
    const draft = await openOrStartDraft(ctx);
    const warnings = [...read.warnings, `Copied in by ${ctx.source?.app ?? "a connected app"}, not read from the original file.`];
    await addDraftFile(ctx, draft.id, { ...read, warnings }, uploadId(draft.id, input));
  }
  return describeImport(ctx);
}
