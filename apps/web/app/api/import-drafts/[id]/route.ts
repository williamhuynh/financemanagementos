import { NextResponse } from "next/server";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { categorise } from "../../../../lib/imports/categorise";
import { reviewDraft } from "../../../../lib/imports/review";
import { errorResponse, withDraft } from "../../../../lib/imports/route-helpers";
import {
  deleteDraftFiles, listDraftFiles, loadCategories, loadRecent, saveDraftFile, setDraftStatus,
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
    const { fileId, account, owner, positiveMeans, rows: changes } = parsed.data;

    const file = (await listDraftFiles(ctx, draft.id)).find((item) => item.id === fileId);
    if (!file) return errorResponse("File not found.", 404);
    const answered = new Set<string>();

    if (account) {
      const known = (await loadRecent(ctx)).accounts.find((item) => item.name === account);
      file.account = account;
      file.owner = owner ?? known?.owner ?? file.owner;
      file.accountSure = true;
      answered.add("account");
    } else if (owner) {
      file.owner = owner;
    }

    if (positiveMeans && file.questions.includes("sign")) {
      if (positiveMeans === "out") {
        if (file.mapping) file.mapping.invertAmount = !file.mapping.invertAmount;
        const flipped = file.rows.map((row) => ({ ...row, amountCents: row.amountCents === 0 ? 0 : -row.amountCents, category: "" }));
        // Money in and money out are categorised differently, so choose again.
        const [categories, { past }] = await Promise.all([loadCategories(ctx), loadRecent(ctx)]);
        file.rows = await categorise(flipped, categories, past);
      }
      answered.add("sign");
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
    const files = (await listDraftFiles(ctx, draft.id)).filter((file) => !fileId || file.id === fileId);
    if (fileId && files.length === 0) return errorResponse("File not found.", 404);
    await deleteDraftFiles(ctx, files.map((file) => file.id));
    if (!fileId) await setDraftStatus(ctx, draft.id, "undone");
    return NextResponse.json({ ok: true });
  });
}
