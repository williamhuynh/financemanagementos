import { NextResponse } from "next/server";
import { errorResponse, withContext } from "../../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { deleteTransactions, updateTransactions } from "../../../../lib/records/transactions";
import { TransactionUpdateSchema, validateBody } from "../../../../lib/validations";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Params) {
  return withContext(request, "delete", DATA_RATE_LIMITS.delete, async (ctx) => {
    await deleteTransactions(ctx, [(await params).id]);
    return NextResponse.json({ ok: true });
  });
}

export async function PATCH(request: Request, { params }: Params) {
  return withContext(request, "write", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(TransactionUpdateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const { category, is_transfer: isTransfer } = parsed.data;
    await updateTransactions(ctx, [(await params).id], { category, isTransfer });
    return NextResponse.json({ ok: true });
  });
}
