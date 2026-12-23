import { NextResponse } from "next/server";
import { originOf, resourceMetadata } from "../../../../lib/mcp/oauth";

export const dynamic = "force-dynamic";

/** Tells Claude where to sign in. Also served under the connector's own path. */
export function GET(request: Request) {
  return NextResponse.json(resourceMetadata(originOf(request.headers)));
}
