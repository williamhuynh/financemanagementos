import { NextResponse } from "next/server";
import { withContext } from "../../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { unmatchTransfers } from "../../../../lib/records/transfers";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withContext(request, "delete", DATA_RATE_LIMITS.delete, async (ctx) => {
    await unmatchTransfers(ctx, [(await params).id]);
    return NextResponse.json({ ok: true });
  });
}
