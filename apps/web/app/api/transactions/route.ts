import { NextResponse } from "next/server";
import { errorResponse, withContext } from "../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../lib/rate-limit";
import { createTransactions } from "../../../lib/records/transactions";
import { TransactionCreateSchema, validateBody } from "../../../lib/validations";

/** Add a transaction by hand. */
export async function POST(request: Request) {
  return withContext(request, "write", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(TransactionCreateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const { date, amount, account_name, category_name, description, currency, notes } = parsed.data;
    const [doc] = await createTransactions(ctx, [{
      date, amountCents: Math.round(amount * 100), account: account_name, category: category_name,
      description: description ?? "", currency, notes,
    }]);
    return NextResponse.json({ ok: true, id: doc.$id }, { status: 201 });
  });
}
