import { NextResponse } from "next/server";
import { DATA_RATE_LIMITS } from "../../../../../lib/rate-limit";
import { MAX_FILE_BYTES, processFile } from "../../../../../lib/imports/process-file";
import { isImage, readScreenshot } from "../../../../../lib/imports/screenshot";
import { errorResponse, withDraft, withProgress } from "../../../../../lib/imports/route-helpers";
import { addDraftFile, addScreenshot, deleteDraftFiles, hasDraftFile, loadDraftContents, uploadId } from "../../../../../lib/imports/store";
import type { ColumnMapping } from "../../../../../lib/imports/types";
import { ImportColumnsSchema, validateBody } from "../../../../../lib/validations";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Read one file into the draft. The file itself is never stored.
 *
 * Form fields:
 *   file     the CSV, Excel or PDF export, or a screenshot (required)
 *   today    the user's own date, used when a screenshot shows none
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

    const input = Buffer.from(await file.arrayBuffer());
    const chosen = form.get("columns");
    const uploaded = uploadId(draft.id, input, typeof chosen === "string" ? chosen : "");
    // Already read: a phone that lost the first reply sends the file again.
    if (await hasDraftFile(ctx, uploaded)) return NextResponse.json({ id: uploaded });

    if (isImage(input)) {
      return withProgress(request, async (report) => {
        report({ step: "reading" });
        const shot = await readScreenshot(ctx, file.name, input, String(form.get("today") ?? ""));
        return NextResponse.json({ id: await addScreenshot(ctx, draft.id, shot, uploaded) }, { status: 201 });
      });
    }

    let columns: ColumnMapping["columns"] | undefined;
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
      ? (await loadDraftContents(ctx, draft.id)).files.find((item) => item.id === replace)
      : undefined;
    if (typeof replace === "string" && !previous) return errorResponse("File not found.", 404);

    return withProgress(request, async (report) => {
      const result = await processFile(ctx, file.name, input, {
        columns,
        // Keep the account already chosen for this file.
        match: previous?.account
          ? { account: { name: previous.account, owner: previous.owner }, sure: previous.accountSure }
          : undefined,
      }, report);
      const id = await addDraftFile(ctx, draft.id, result, uploaded);
      if (previous) await deleteDraftFiles(ctx, [previous.id]);
      return NextResponse.json({ id }, { status: 201 });
    });
  });
}
