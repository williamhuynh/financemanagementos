import { NextResponse } from "next/server";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { categorise } from "../../../../lib/imports/categorise";
import { flipFile, settleSign } from "../../../../lib/imports/process-file";
import { updateBalances } from "../../../../lib/imports/balances";
import { reviewDraft } from "../../../../lib/imports/review";
import { errorResponse, withDraft } from "../../../../lib/imports/route-helpers";
import {
  clearDraft, deleteDraftFiles, loadCategories, loadDraftContents, loadRecent, recallSign, saveDraftFile, saveScreenshot, setDraftStatus,
} from "../../../../lib/imports/store";
import { ImportDraftUpdateSchema, validateBody } from "../../../../lib/validations";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Everything the review screen needs. */
export async function GET(request: Request, { params }: Params) {
  return withDraft(request, params, "write", DATA_RATE_LIMITS.read, async (ctx, draft) => {
    const [{ review }, { accounts }, categories] = await Promise.all([
      reviewDraft(ctx, draft), loadRecent(ctx), loadCategories(ctx),
    ]);
    return NextResponse.json({ ...review, accounts: accounts.map(({ name }) => name), categories });
  });
}

/** Answer a question about a file, or change which rows are saved. */
export async function PATCH(request: Request, { params }: Params) {
  return withDraft(request, params, "write", DATA_RATE_LIMITS.importEdit, async (ctx, draft) => {
    if (draft.status !== "open") return errorResponse("This import is already being saved.", 409);
    const parsed = validateBody(ImportDraftUpdateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const { fileId, account, owner, positiveMeans, swapSign, rows: changes, balances } = parsed.data;

    const contents = await loadDraftContents(ctx, draft.id);
    const shot = contents.screenshots.find((item) => item.id === fileId);
    if (shot) {
      const result = await updateBalances(ctx, shot, balances ?? []);
      if ("error" in result) return errorResponse(result.error, 400);
      await saveScreenshot(ctx, result.shot);
      return NextResponse.json({ ok: true });
    }
    const saved = contents.files.find((item) => item.id === fileId);
    if (!saved) return errorResponse("File not found.", 404);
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
        if (changes.some(({ category }) => category && !known.has(category))) return errorResponse("Unknown category.", 400);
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
    return NextResponse.json({ ok: true });
  });
}

/** Remove one file (`?file=`), or discard the whole import. */
export async function DELETE(request: Request, { params }: Params) {
  return withDraft(request, params, "write", DATA_RATE_LIMITS.delete, async (ctx, draft) => {
    if (draft.status !== "open") return errorResponse("This import is already being saved.", 409);
    const fileId = new URL(request.url).searchParams.get("file");
    if (!fileId) {
      await clearDraft(ctx, draft.id);
      await setDraftStatus(ctx, draft.id, "undone");
      return NextResponse.json({ ok: true });
    }
    const { files, screenshots } = await loadDraftContents(ctx, draft.id);
    if (![...files, ...screenshots].some((file) => file.id === fileId)) return errorResponse("File not found.", 404);
    await deleteDraftFiles(ctx, [fileId]);
    return NextResponse.json({ ok: true });
  });
}
