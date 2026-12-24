import { NextResponse } from "next/server";
import { withContext } from "../../../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../../../lib/rate-limit";
import { deleteValue } from "../../../../../lib/records/assets";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withContext(request, "delete", DATA_RATE_LIMITS.delete, async (ctx) => {
    await deleteValue(ctx, (await params).id);
    return NextResponse.json({ ok: true });
  });
}
