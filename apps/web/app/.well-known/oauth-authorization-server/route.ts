import { NextResponse } from "next/server";
import { originOf, serverMetadata } from "../../../lib/mcp/oauth";

export const dynamic = "force-dynamic";

/** Describes how sign-in works for the Claude connector. */
export function GET(request: Request) {
  return NextResponse.json(serverMetadata(originOf(request.headers)));
}
