import { NextResponse } from "next/server";
import { errorResponse, withContext } from "../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../lib/rate-limit";
import { matchTransfers } from "../../../lib/records/transfers";
import { TransferPairCreateSchema, validateBody } from "../../../lib/validations";

/** Match two transactions as a transfer between the user's own accounts. */
export async function POST(request: Request) {
  return withContext(request, "write", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(TransferPairCreateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const [pair] = await matchTransfers(ctx, [parsed.data]);
    return NextResponse.json({ ok: true, id: pair.pairId });
  });
}
