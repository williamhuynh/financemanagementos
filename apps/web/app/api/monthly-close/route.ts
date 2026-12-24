import { NextResponse } from "next/server";
import { getMonthlyCloseSummary } from "../../../lib/data";
import { errorResponse, withContext } from "../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../lib/rate-limit";
import { closeMonth, reopenMonth } from "../../../lib/records/months";
import { MonthlyCloseCreateSchema, MonthlyCloseReopenSchema, validateBody } from "../../../lib/validations";

export async function GET(request: Request) {
  return withContext(request, "read", DATA_RATE_LIMITS.read, async (ctx) => {
    const month = new URL(request.url).searchParams.get("month") ?? "";
    if (month && !/^\d{4}-\d{2}$/.test(month)) return errorResponse("Invalid month format.", 400);
    return NextResponse.json(await getMonthlyCloseSummary(ctx.workspaceId, ctx.currency, month || undefined));
  });
}

export async function POST(request: Request) {
  return withContext(request, "admin", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(MonthlyCloseCreateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const { snapshotId } = await closeMonth(ctx, parsed.data.month, parsed.data.notes);
    return NextResponse.json({ ok: true, status: "closed", snapshotId });
  });
}

export async function PATCH(request: Request) {
  return withContext(request, "admin", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(MonthlyCloseReopenSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    await reopenMonth(ctx, parsed.data.month, parsed.data.notes);
    return NextResponse.json({ ok: true, status: "open" });
  });
}
