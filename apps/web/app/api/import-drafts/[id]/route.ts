import { NextResponse } from "next/server";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { updateDraft } from "../../../../lib/imports/answers";
import { reviewDraft } from "../../../../lib/imports/review";
import { errorResponse, withDraft } from "../../../../lib/imports/route-helpers";
import {
  clearDraft, deleteDraftFiles, loadCategories, loadDraftContents, loadRecent, setDraftStatus,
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
    const parsed = validateBody(ImportDraftUpdateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const problem = await updateDraft(ctx, draft, parsed.data);
    return problem ? errorResponse(problem.error, problem.status) : NextResponse.json({ ok: true });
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
