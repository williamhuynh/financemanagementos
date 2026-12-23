import { NextResponse } from "next/server";
import { DATA_RATE_LIMITS } from "../../../../../lib/rate-limit";
import { MAX_FILE_BYTES, processFile } from "../../../../../lib/imports/process-file";
import { errorResponse, withDraft } from "../../../../../lib/imports/route-helpers";
import { addDraftFile, deleteDraftFiles, listDraftFiles } from "../../../../../lib/imports/store";
import type { ColumnMapping } from "../../../../../lib/imports/types";
import { ImportColumnsSchema, validateBody } from "../../../../../lib/validations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Read one file into the draft. The file itself is never stored.
 *
 * Form fields:
 *   file     the CSV, Excel or PDF export (required)
 *   columns  JSON column choices, when the user corrects them
 *   replace  ID of the draft file this one takes over from
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withDraft(request, params, "write", DATA_RATE_LIMITS.importFile, async (ctx, draft) => {
    if (draft.status !== "open") return errorResponse("This import is already being saved.", 409);

    const form = await request.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") return errorResponse("No file provided.", 400);
    if (file.size > MAX_FILE_BYTES) return errorResponse("This file is over 4 MB. Export a shorter period.", 413);

    let columns: ColumnMapping["columns"] | undefined;
    const chosen = form.get("columns");
    if (typeof chosen === "string") {
      let body: unknown;
      try {
        body = JSON.parse(chosen);
      } catch {
        return errorResponse("Invalid column choices.", 400);
      }
      const parsed = validateBody(ImportColumnsSchema, body);
      if (!parsed.success) return errorResponse(parsed.error, 400);
      columns = parsed.data;
    }

    const replace = form.get("replace");
    const previous = typeof replace === "string"
      ? (await listDraftFiles(ctx, draft.id)).find((item) => item.id === replace)
      : undefined;
    if (typeof replace === "string" && !previous) return errorResponse("File not found.", 404);

    const result = await processFile(ctx, file.name, Buffer.from(await file.arrayBuffer()), {
      columns,
      // Keep the account already chosen for this file.
      match: previous?.account
        ? { account: { name: previous.account, owner: previous.owner }, sure: previous.accountSure }
        : undefined,
    });
    const id = await addDraftFile(ctx, draft.id, result);
    if (previous) await deleteDraftFiles(ctx, [previous.id]);
    return NextResponse.json({ id }, { status: 201 });
  });
}
