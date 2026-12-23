import { NextResponse } from "next/server";
import { z } from "zod";
import { registerClient } from "../../../../lib/mcp/clients";
import { DATA_RATE_LIMITS, rateLimit } from "../../../../lib/rate-limit";

export const dynamic = "force-dynamic";

const RegisterSchema = z.object({
  redirect_uris: z.array(z.string()).min(1).max(20),
  client_name: z.string().max(1000).optional().catch(undefined),
});

/** An app introduces itself here before asking the user for access. This alone gives it none. */
export async function POST(request: Request) {
  const blocked = await rateLimit(request, DATA_RATE_LIMITS.mcp);
  if (blocked) return blocked;
  const parsed = RegisterSchema.safeParse(await request.json().catch(() => null));
  const client = parsed.success ? registerClient(parsed.data.client_name ?? "", parsed.data.redirect_uris) : null;
  if (!client) {
    return NextResponse.json(
      { error: "invalid_redirect_uri", error_description: "Use https, localhost or your app's own scheme for every callback address." }, { status: 400 }
    );
  }
  return NextResponse.json({
    client_id: client.id,
    client_name: client.name,
    redirect_uris: client.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, { status: 201 });
}
