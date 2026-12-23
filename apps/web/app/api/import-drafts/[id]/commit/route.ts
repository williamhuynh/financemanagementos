import { NextResponse } from "next/server";
import { getClientIp, writeAuditLog } from "../../../../../lib/audit";
import { DATA_RATE_LIMITS } from "../../../../../lib/rate-limit";
import { commitDraft } from "../../../../../lib/imports/commit";
import { errorResponse, withDraft, withProgress, WORK_BUDGET_MS } from "../../../../../lib/imports/route-helpers";
import { clearDraft } from "../../../../../lib/imports/store";
import { ImportDraftCommitSchema, validateBody } from "../../../../../lib/validations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Save the approved rows. Call again while the response has `done: false`. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const deadline = Date.now() + WORK_BUDGET_MS;
  return withDraft(request, params, "write", DATA_RATE_LIMITS.bulk, async (ctx, draft) => {
    if (draft.status === "committed") {
      // Saved already, but an earlier attempt may have stopped before cleaning up.
      await clearDraft(ctx, draft.id);
      return NextResponse.json({ done: true });
    }
    if (draft.status === "undone") return errorResponse("This import was undone.", 409);
    const parsed = validateBody(ImportDraftCommitSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);

    return withProgress(request, async (report) => {
      const result = await commitDraft(ctx, draft, parsed.data.approval, ctx.currency, deadline, report);
      if ("conflict" in result) return errorResponse(result.conflict, 409);
      if (result.done) {
        writeAuditLog(ctx.databases, ctx.config.databaseId, {
          workspace_id: ctx.workspaceId, user_id: ctx.user.$id, action: "import",
          resource_type: "import_draft", resource_id: draft.id,
          summary: `Imported ${result.saved} transactions and ${result.balances} asset values`, ip_address: getClientIp(request),
        });
      }
      return NextResponse.json(result);
    });
  });
}
