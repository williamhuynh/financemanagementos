import { createMcpHandler } from "@modelcontextprotocol/server";
import { NextResponse } from "next/server";
import { authenticate } from "../../../lib/mcp/authenticate";
import { MCP_PATH, originOf, SCOPE } from "../../../lib/mcp/oauth";
import { buildServer } from "../../../lib/mcp/server";
import { DATA_RATE_LIMITS, rateLimit } from "../../../lib/rate-limit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The connector for AI apps. Each request stands alone and carries its own access token. */
async function handle(request: Request) {
  const blocked = await rateLimit(request, DATA_RATE_LIMITS.mcp);
  if (blocked) return blocked;
  try {
    const ctx = await authenticate(request);
    if (!ctx) {
      const metadata = `${originOf(request.headers)}/.well-known/oauth-protected-resource${MCP_PATH}`;
      const sent = request.headers.has("authorization") ? 'error="invalid_token", ' : "";
      return NextResponse.json({ error: "Unauthorized" }, {
        status: 401, headers: { "WWW-Authenticate": `Bearer ${sent}resource_metadata="${metadata}", scope="${SCOPE}"` },
      });
    }
    return await createMcpHandler(() => buildServer(ctx), { maxSubscriptions: 0 }).fetch(request);
  } catch (error) {
    console.error("Connector error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export { handle as DELETE, handle as GET, handle as POST };
