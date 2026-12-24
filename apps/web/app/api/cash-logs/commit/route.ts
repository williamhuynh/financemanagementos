import { NextResponse } from "next/server";
import { errorResponse, withContext } from "../../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { commitCashNotes } from "../../../../lib/records/cash";
import { CashLogCommitSchema, validateBody } from "../../../../lib/validations";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return withContext(request, "admin", DATA_RATE_LIMITS.bulk, async (ctx) => {
    const parsed = validateBody(CashLogCommitSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const { transactionIds, notes } = await commitCashNotes(ctx, parsed.data.processed);
    return NextResponse.json({ success: true, transactionsCreated: transactionIds.length, logsCommitted: notes });
  });
}
