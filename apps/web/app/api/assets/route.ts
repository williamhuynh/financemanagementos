import { NextResponse } from "next/server";
import { errorResponse, withContext } from "../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../lib/rate-limit";
import { createAsset } from "../../../lib/records/assets";
import { AssetCreateSchema, validateBody } from "../../../lib/validations";

export async function POST(request: Request) {
  return withContext(request, "write", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(AssetCreateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const { name, type, owner, currency } = parsed.data;
    await createAsset(ctx, { name, type, owner: owner || undefined, currency: currency || undefined });
    return NextResponse.json({ ok: true });
  });
}
