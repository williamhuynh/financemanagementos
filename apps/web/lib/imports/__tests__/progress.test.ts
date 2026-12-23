// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { progressPercent, PROGRESS_TYPE, readProgress, type ImportProgress } from "../progress";
import { ImportFileError } from "../process-file";
import { withProgress } from "../route-helpers";

vi.mock("../../api-auth");
vi.mock("../../workspace-guard");

const request = (accept = PROGRESS_TYPE) => new Request("http://localhost", { headers: { accept } });

describe("progress", () => {
  it("sends each update, then the result", async () => {
    const seen: ImportProgress[] = [];
    const response = await withProgress(request(), async (report) => {
      report({ step: "saving", done: 25, total: 50 });
      return Response.json({ id: "x" }, { status: 201 });
    });
    expect(await readProgress(response, (progress) => seen.push(progress))).toEqual({ status: 201, body: { id: "x" } });
    expect(seen).toEqual([{ step: "saving", done: 25, total: 50 }]);
  });

  it("passes on the message when the work fails", async () => {
    const response = await withProgress(request(), async () => {
      throw new ImportFileError("No transactions were found in this file.");
    });
    expect(await readProgress(response, () => {}))
      .toEqual({ status: 422, body: { error: "No transactions were found in this file." } });
  });

  it("answers normally when progress is not asked for", async () => {
    const response = await withProgress(request("*/*"), async () => Response.json({ ok: true }));
    expect(await response.json()).toEqual({ ok: true });
  });

  it("finishes the work when the phone goes away", async () => {
    let finish = () => {};
    const finished = vi.fn();
    const response = await withProgress(request(), async (report) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      report({ step: "finishing" });
      finished();
      return Response.json({});
    });
    await response.body!.cancel();
    finish();
    await vi.waitFor(() => expect(finished).toHaveBeenCalled());
  });

  it("treats a cut-off reply as a failure", async () => {
    await expect(readProgress(new Response('{"progress":{"step":"reading"}}\n'), () => {})).rejects.toBeInstanceOf(TypeError);
  });

  it("never moves the bar backwards", () => {
    const steps: ImportProgress[] = [
      { step: "sending" }, { step: "reading" }, { step: "reading", done: 3, total: 9 }, { step: "reading", done: 9, total: 9 },
      { step: "matching" }, { step: "sorting", done: 0, total: 80 }, { step: "sorting", done: 80, total: 80 }, { step: "checking" },
    ];
    const percents = steps.map(progressPercent);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.at(-1)).toBeLessThan(100);
  });
});
