import { NextResponse } from "next/server";
import { getClientIp, writeAuditLog } from "../../../../../lib/audit";
import { DATA_RATE_LIMITS } from "../../../../../lib/rate-limit";
import { commitDraft } from "../../../../../lib/imports/commit";
import { errorResponse, withDraft, WORK_BUDGET_MS } from "../../../../../lib/imports/route-helpers";
import { deleteDraftFiles, listDraftFiles } from "../../../../../lib/imports/store";
import { ImportDraftCommitSchema, validateBody } from "../../../../../lib/validations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Save the approved rows. Call again while the response has `done: false`. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const deadline = Date.now() + WORK_BUDGET_MS;
  return withDraft(request, params, "write", DATA_RATE_LIMITS.bulk, async (ctx, draft) => {
    if (draft.status === "committed") {
      // Saved already, but an earlier attempt may have stopped before cleaning up.
      await deleteDraftFiles(ctx, (await listDraftFiles(ctx, draft.id)).map((file) => file.id));
      return NextResponse.json({ done: true });
    }
    if (draft.status === "undone") return errorResponse("This import was undone.", 409);
    const parsed = validateBody(ImportDraftCommitSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);

    const result = await commitDraft(ctx, draft, parsed.data.approval, ctx.currency, deadline);
    if ("conflict" in result) return errorResponse(result.conflict, 409);
    if (result.done) {
      writeAuditLog(ctx.databases, ctx.config.databaseId, {
        workspace_id: ctx.workspaceId, user_id: ctx.user.$id, action: "import",
        resource_type: "import_draft", resource_id: draft.id,
        summary: `Imported ${result.saved} transactions`, ip_address: getClientIp(request),
      });
    }
    return NextResponse.json(result);
  });
}
