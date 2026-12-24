import { NextResponse } from "next/server";
import { errorResponse, withContext } from "../../../../lib/imports/route-helpers";
import { DATA_RATE_LIMITS } from "../../../../lib/rate-limit";
import { deleteCategory, findCategory, updateCategory } from "../../../../lib/records/categories";
import { CategoryDeleteSchema, CategoryUpdateSchema, validateBody } from "../../../../lib/validations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: RouteContext) {
  return withContext(request, "admin", DATA_RATE_LIMITS.write, async (ctx) => {
    const parsed = validateBody(CategoryUpdateSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const category = await findCategory(ctx, { id: (await params).id });
    const { renamed } = await updateCategory(ctx, category, parsed.data);
    return NextResponse.json({ ok: true, renamed_count: renamed });
  });
}

export async function DELETE(request: Request, { params }: RouteContext) {
  return withContext(request, "admin", DATA_RATE_LIMITS.delete, async (ctx) => {
    const parsed = validateBody(CategoryDeleteSchema, await request.json());
    if (!parsed.success) return errorResponse(parsed.error, 400);
    const category = await findCategory(ctx, { id: (await params).id });
    const { moved } = await deleteCategory(ctx, category, parsed.data.remap_to);
    return NextResponse.json({ ok: true, remapped_count: moved });
  });
}
