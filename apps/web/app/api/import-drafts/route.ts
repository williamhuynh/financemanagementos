import { NextResponse } from "next/server";
import { DATA_RATE_LIMITS } from "../../../lib/rate-limit";
import { withContext } from "../../../lib/imports/route-helpers";
import { createDraft, findOpenDraft } from "../../../lib/imports/store";

export const dynamic = "force-dynamic";

/** The user's unfinished import, or null. */
export async function GET(request: Request) {
  return withContext(request, "write", DATA_RATE_LIMITS.read, async (ctx) =>
    NextResponse.json({ draft: await findOpenDraft(ctx) }));
}

/** Start an import, or carry on with the unfinished one. */
export async function POST(request: Request) {
  return withContext(request, "write", DATA_RATE_LIMITS.write, async (ctx) =>
    NextResponse.json({ draft: (await findOpenDraft(ctx)) ?? (await createDraft(ctx)) }));
}
