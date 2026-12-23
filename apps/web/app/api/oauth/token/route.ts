import { NextResponse } from "next/server";
import { createDatabasesClient, getServerConfig } from "../../../../lib/api-auth";
import { isKnownClient } from "../../../../lib/mcp/clients";
import { exchangeCode, isOwnResource, originOf, refreshTokens } from "../../../../lib/mcp/oauth";
import { DATA_RATE_LIMITS, rateLimit } from "../../../../lib/rate-limit";

export const dynamic = "force-dynamic";

const reply = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Swap a code or a refresh token for new tokens. */
export async function POST(request: Request) {
  const blocked = await rateLimit(request, DATA_RATE_LIMITS.mcp);
  if (blocked) return blocked;
  try {
    const form = new URLSearchParams(await request.text());
    const field = (name: string) => form.get(name) ?? "";
    const clientId = field("client_id");
    if (!isKnownClient(clientId)) return reply({ error: "invalid_client" }, 401);
    if (form.has("resource") && !isOwnResource(field("resource"), originOf(request.headers))) {
      return reply({ error: "invalid_target" }, 400);
    }
    const config = getServerConfig();
    if (!config) throw new Error("Server configuration missing");
    const store = { databases: createDatabasesClient(config), config };

    const grant = field("grant_type");
    if (grant !== "authorization_code" && grant !== "refresh_token") return reply({ error: "unsupported_grant_type" }, 400);
    const tokens = grant === "refresh_token"
      ? await refreshTokens(store, clientId, field("refresh_token"))
      : await exchangeCode(store, clientId, field("code"), field("redirect_uri"), field("code_verifier"));
    return tokens ? reply(tokens) : reply({ error: "invalid_grant" }, 400);
  } catch (error) {
    console.error("Connector token error:", error);
    return reply({ error: "server_error" }, 500);
  }
}
