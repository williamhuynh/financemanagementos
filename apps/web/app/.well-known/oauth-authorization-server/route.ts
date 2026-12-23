import { NextResponse } from "next/server";
import { originOf, serverMetadata } from "../../../lib/mcp/oauth";

export const dynamic = "force-dynamic";

/** Describes how sign-in works for connected apps. */
export function GET(request: Request) {
  return NextResponse.json(serverMetadata(originOf(request.headers)));
}
