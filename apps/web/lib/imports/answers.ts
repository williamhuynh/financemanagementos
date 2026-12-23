import type { z } from "zod";
import type { ImportDraftUpdateSchema } from "../validations";
import { updateBalances } from "./balances";
import { categorise } from "./categorise";
import { flipFile, settleSign } from "./process-file";
import {
  loadCategories, loadDraftContents, loadRecent, recallSign, saveDraftFile, saveScreenshot, type Draft, type DraftContext,
} from "./store";

export type DraftUpdate = z.infer<typeof ImportDraftUpdateSchema>;

/** Answer a question about a file, or change what is saved. Returns the problem, if there is one. */
export async function updateDraft(
  ctx: DraftContext, draft: Draft, { fileId, account, owner, positiveMeans, swapSign, rows: changes, balances }: DraftUpdate
): Promise<{ error: string; status: number } | null> {
  if (draft.status !== "open") return { error: "This import is already being saved.", status: 409 };
  const contents = await loadDraftContents(ctx, draft.id);
  const shot = contents.screenshots.find((item) => item.id === fileId);
  if (shot) {
    const result = await updateBalances(ctx, shot, balances ?? []);
    if ("error" in result) return { error: result.error, status: 400 };
    await saveScreenshot(ctx, result.shot);
    return null;
  }
  const saved = contents.files.find((item) => item.id === fileId);
  if (!saved) return { error: "File not found.", status: 404 };
  let file = saved;
  const answered = new Set<string>();

  if (account) {
    const { accounts, history } = await loadRecent(ctx);
    const known = accounts.find((item) => item.name === account);
    const previousAccount = file.account;
    file.account = account;
    file.owner = owner ?? known?.owner ?? file.owner;
    file.accountSure = true;
    answered.add("account");
    if (file.signFrom !== "user" && account !== previousAccount) {
      // Undo the other account's setting before applying this one's.
      if (file.signFrom === "account" && file.mapping?.invertAmount) file = flipFile(file);
      file = settleSign(file, history, await recallSign(ctx, account, file));
    }
  } else if (owner) {
    file.owner = owner;
  }

  if (swapSign || (positiveMeans && file.questions.includes("sign"))) {
    if (swapSign || positiveMeans === "out") file = flipFile(file);
    file.signFrom = "user";
    answered.add("sign");
  }

  if (file.rows !== saved.rows) {
    // Money in and money out are categorised differently, so choose again.
    const [categories, { past }] = await Promise.all([loadCategories(ctx), loadRecent(ctx)]);
    file.rows = await categorise(file.rows, categories, past);
  }

  if (changes) {
    const byIndex = new Map(changes.map((change) => [change.index, change]));
    if (changes.some((change) => change.category)) {
      const known = new Set(await loadCategories(ctx));
      if (changes.some(({ category }) => category && !known.has(category))) return { error: "Unknown category.", status: 400 };
    }
    file.rows = file.rows.map((row) => {
      const change = byIndex.get(row.index);
      if (!change) return row;
      return {
        ...row,
        ...(change.include === undefined ? {} : { includeOverride: change.include }),
        ...(change.category ? { category: change.category, categoryConfident: true } : {}),
      };
    });
  }

  file.questions = file.questions.filter((question) => !answered.has(question));
  await saveDraftFile(ctx, file);
  return null;
}
