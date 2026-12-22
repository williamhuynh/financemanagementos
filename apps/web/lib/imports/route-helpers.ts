import { NextResponse } from "next/server";
import { getApiContext } from "../api-auth";
import { rateLimit } from "../rate-limit";
import { requireWorkspacePermission } from "../workspace-guard";
import type { ApiContext, Permission } from "../workspace-types";
import { ImportFileError } from "./process-file";
import { getDraft, type Draft } from "./store";

type Limit = Parameters<typeof rateLimit>[1];

/** Vercel stops a request at 60 seconds, so long jobs pause before that and resume. */
export const WORK_BUDGET_MS = 40_000;

export const errorResponse = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Shared checks for every import draft route: rate limit, sign-in, permission, errors. */
export async function withContext(
  request: Request, permission: Permission, limit: Limit, handler: (ctx: ApiContext) => Promise<Response>
): Promise<Response> {
  const blocked = await rateLimit(request, limit);
  if (blocked) return blocked;
  try {
    const ctx = await getApiContext();
    if (!ctx) return errorResponse("Unauthorized", 401);
    await requireWorkspacePermission(ctx.workspaceId, ctx.user.$id, permission);
    return await handler(ctx);
  } catch (error) {
    if (error instanceof ImportFileError) return errorResponse(error.message, 422);
    if (error instanceof Error) {
      if (error.message.includes("not member")) return errorResponse("Access denied", 403);
      if (error.message.includes("Insufficient permission")) return errorResponse("Insufficient permissions", 403);
    }
    console.error("Import draft error:", error);
    return errorResponse("Internal server error", 500);
  }
}

/** As withContext, and also finds the draft in the caller's workspace. */
export function withDraft(
  request: Request, params: Promise<{ id: string }>, permission: Permission, limit: Limit,
  handler: (ctx: ApiContext, draft: Draft) => Promise<Response>
) {
  return withContext(request, permission, limit, async (ctx) => {
    const draft = await getDraft(ctx, (await params).id);
    return draft ? handler(ctx, draft) : errorResponse("Import not found.", 404);
  });
}
