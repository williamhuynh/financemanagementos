import { NextResponse } from "next/server";
import { getApiContext } from "../../../../lib/api-auth";
import { getClientIp, writeAuditLog } from "../../../../lib/audit";
import { answerUrl, createCode, originOf, readAccessRequest } from "../../../../lib/mcp/oauth";
import { DATA_RATE_LIMITS, rateLimit } from "../../../../lib/rate-limit";
import { requireWorkspacePermission } from "../../../../lib/workspace-guard";
import { ConnectorApprovalSchema, validateBody } from "../../../../lib/validations";

export const dynamic = "force-dynamic";

/** Record that the signed-in user allowed an app in, and say where to send the browser. */
export async function POST(request: Request) {
  const blocked = await rateLimit(request, DATA_RATE_LIMITS.write);
  if (blocked) return blocked;
  try {
    const ctx = await getApiContext();
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const parsed = validateBody(ConnectorApprovalSchema, await request.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error }, { status: 400 });
    // The page named this workspace. Another tab may have switched since.
    if (parsed.data.workspaceId !== ctx.workspaceId) {
      return NextResponse.json({ error: "You switched workspace. Reload this page and check it again." }, { status: 409 });
    }
    await requireWorkspacePermission(ctx.workspaceId, ctx.user.$id, "read");
    const origin = originOf(request.headers);
    const access = readAccessRequest(new URLSearchParams(parsed.data.query), origin);
    if (!access) return NextResponse.json({ error: "This sign-in link is not valid." }, { status: 400 });

    const code = await createCode(ctx, { userId: ctx.user.$id, workspaceId: ctx.workspaceId }, access);
    writeAuditLog(ctx.databases, ctx.config.databaseId, {
      workspace_id: ctx.workspaceId, user_id: ctx.user.$id, action: "create",
      resource_type: "mcp_connection", resource_id: ctx.user.$id,
      summary: `Allowed ${access.app} to connect`, ip_address: getClientIp(request),
    });
    return NextResponse.json({ redirectTo: answerUrl(access, origin, { code }) });
  } catch (error) {
    console.error("Connector approval error:", error);
    return NextResponse.json({ error: "Could not connect. Try again." }, { status: 500 });
  }
}
