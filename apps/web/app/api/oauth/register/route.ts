import { NextResponse } from "next/server";
import { z } from "zod";
import { appFor, CLIENT_ID } from "../../../../lib/mcp/oauth";
import { DATA_RATE_LIMITS, rateLimit } from "../../../../lib/rate-limit";

export const dynamic = "force-dynamic";

const RegisterSchema = z.object({ redirect_uris: z.array(z.string()).min(1).max(10) });

/** Claude introduces itself here. Every accepted app is the same public client, so nothing is saved. */
export async function POST(request: Request) {
  const blocked = await rateLimit(request, DATA_RATE_LIMITS.mcp);
  if (blocked) return blocked;
  const parsed = RegisterSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !parsed.data.redirect_uris.every(appFor)) {
    return NextResponse.json(
      { error: "invalid_redirect_uri", error_description: "Only Claude can connect to Tandemly." }, { status: 400 }
    );
  }
  return NextResponse.json({
    client_id: CLIENT_ID,
    client_name: "Claude",
    redirect_uris: parsed.data.redirect_uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, { status: 201 });
}
