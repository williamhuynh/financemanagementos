import { NextResponse } from "next/server";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { findMissing } from "../../../../lib/imports/missing";
import { withContext } from "../../../../lib/imports/route-helpers";

export const dynamic = "force-dynamic";

/** Accounts and assets that need an update. */
export async function GET(request: Request) {
  return withContext(request, "write", DATA_RATE_LIMITS.read, async (ctx) => NextResponse.json(await findMissing(ctx)));
}
