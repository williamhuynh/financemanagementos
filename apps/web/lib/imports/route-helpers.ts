import { NextResponse } from "next/server";
import { getApiContext } from "../api-auth";
import { getClientIp } from "../audit";
import { Problem } from "../problem";
import { rateLimit } from "../rate-limit";
import { requireWorkspacePermission } from "../workspace-guard";
import type { ApiContext, Permission } from "../workspace-types";
import { ImportFileError } from "./process-file";
import { PROGRESS_TYPE, type Report } from "./progress";
import { getDraft, type Draft } from "./store";

type Limit = Parameters<typeof rateLimit>[1];

/** Vercel stops a request at 60 seconds, so long jobs pause before that and resume. */
export const WORK_BUDGET_MS = 40_000;

export const errorResponse = (error: string, status: number) => NextResponse.json({ error }, { status });

function toErrorResponse(error: unknown) {
  if (error instanceof Problem) return errorResponse(error.message, error.status);
  if (error instanceof ImportFileError) return errorResponse(error.message, 422);
  if (error instanceof Error) {
    if (error.message.includes("not member")) return errorResponse("Access denied", 403);
    if (error.message.includes("Insufficient permission")) return errorResponse("Insufficient permissions", 403);
  }
  console.error("Request failed:", error);
  return errorResponse("Internal server error", 500);
}

/** Often enough that a phone or network does not drop a quiet connection. */
const HEARTBEAT_MS = 5_000;

/**
 * Do slow work, telling the screen how it is going when it asks to know.
 * The final line carries the status and body the plain response would have had.
 */
export async function withProgress(request: Request, work: (report: Report) => Promise<Response>): Promise<Response> {
  if (!request.headers.get("accept")?.includes(PROGRESS_TYPE)) return work(() => {});
  const encoder = new TextEncoder();
  let open = true;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (line: unknown) => {
        if (open) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      };
      send({});
      const heartbeat = setInterval(() => send({}), HEARTBEAT_MS);
      // If the phone goes away the work still finishes, so sending the file again finds it done.
      const response = await work((progress) => send({ progress })).catch(toErrorResponse);
      clearInterval(heartbeat);
      send({ status: response.status, body: await response.json() });
      if (open) controller.close();
    },
    cancel() {
      open = false;
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": PROGRESS_TYPE, "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}

/** Shared checks for a route: rate limit, sign-in, permission, errors. */
export async function withContext(
  request: Request, permission: Permission, limit: Limit, handler: (ctx: ApiContext) => Promise<Response>
): Promise<Response> {
  const blocked = await rateLimit(request, limit);
  if (blocked) return blocked;
  try {
    const ctx = await getApiContext();
    if (!ctx) return errorResponse("Unauthorized", 401);
    await requireWorkspacePermission(ctx.workspaceId, ctx.user.$id, permission);
    return await handler({ ...ctx, source: { ip: getClientIp(request) } });
  } catch (error) {
    return toErrorResponse(error);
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
