import { NextResponse } from "next/server";
import { errorResponse, withContext } from "../../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { deleteAsset, updateAsset } from "../../../../lib/records/assets";
import { AssetUpdateSchema, validateBody } from "../../../../lib/validations";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: RouteContext) {
  return withContext(request, "write", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(AssetUpdateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    await updateAsset(ctx, (await params).id, parsed.data);
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(request: Request, { params }: RouteContext) {
  return withContext(request, "delete", DATA_RATE_LIMITS.delete, async (ctx) => {
    await deleteAsset(ctx, (await params).id);
    return NextResponse.json({ ok: true });
  });
}
