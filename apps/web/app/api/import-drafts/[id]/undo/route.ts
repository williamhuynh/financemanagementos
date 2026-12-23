import { NextResponse } from "next/server";
import { getClientIp, writeAuditLog } from "../../../../../lib/audit";
import { DATA_RATE_LIMITS } from "../../../../../lib/rate-limit";
import { undoDraft } from "../../../../../lib/imports/commit";
import { errorResponse, withDraft, WORK_BUDGET_MS } from "../../../../../lib/imports/route-helpers";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Remove what an import saved. Call again while the response has `done: false`. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const deadline = Date.now() + WORK_BUDGET_MS;
  return withDraft(request, params, "delete", DATA_RATE_LIMITS.bulk, async (ctx, draft) => {
    if (draft.status === "open") return errorResponse("This import has not been saved.", 409);
    const result = await undoDraft(ctx, draft, deadline);
    if (result.done) {
      writeAuditLog(ctx.databases, ctx.config.databaseId, {
        workspace_id: ctx.workspaceId, user_id: ctx.user.$id, action: "delete",
        resource_type: "import_draft", resource_id: draft.id,
        summary: "Undid an import", ip_address: getClientIp(request),
      });
    }
    return NextResponse.json(result);
  });
}
