import { NextResponse } from "next/server";
import { getClientIp, writeAuditLog } from "../../../../lib/audit";
import { errorResponse, withContext } from "../../../../lib/imports/route-helpers";
import { listConnections, removeConnection } from "../../../../lib/mcp/oauth";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";

export const dynamic = "force-dynamic";

/** The signed-in user's own connected apps. */
export async function GET(request: Request) {
  return withContext(request, "read", DATA_RATE_LIMITS.read, async (ctx) =>
    NextResponse.json({ connections: await listConnections(ctx, { userId: ctx.user.$id, workspaceId: ctx.workspaceId }) }));
}

/** Disconnect one (`?id=`). It can only be the user's own, so read access is enough. */
export async function DELETE(request: Request) {
  return withContext(request, "read", DATA_RATE_LIMITS.delete, async (ctx) => {
    const id = new URL(request.url).searchParams.get("id") ?? "";
    if (!/^\w{1,36}$/.test(id) || !(await removeConnection(ctx, ctx.user.$id, id))) return errorResponse("Connection not found.", 404);
    writeAuditLog(ctx.databases, ctx.config.databaseId, {
      workspace_id: ctx.workspaceId, user_id: ctx.user.$id, action: "delete",
      resource_type: "mcp_connection", resource_id: id,
      summary: "Disconnected Claude", ip_address: getClientIp(request),
    });
    return NextResponse.json({ ok: true });
  });
}
