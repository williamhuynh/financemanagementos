import { NextResponse } from "next/server";
import { errorResponse, withContext } from "../../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { createValues } from "../../../../lib/records/assets";
import { AssetValuesCreateSchema, validateBody } from "../../../../lib/validations";

export async function POST(request: Request) {
  return withContext(request, "write", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(AssetValuesCreateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const { items, recordedAt } = parsed.data;
    return NextResponse.json({ ok: true, created: await createValues(ctx, items, recordedAt || undefined) });
  });
}
