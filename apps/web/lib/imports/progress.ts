/** How a long upload or save is going. Shared by the import routes and the screen. */
export type ImportProgress = {
  step: "sending" | "reading" | "matching" | "sorting" | "checking" | "saving" | "finishing";
  done?: number;
  total?: number;
};
export type Report = (progress: ImportProgress) => void;

/** Asking for this type gets one JSON line per update, then one with the result. */
export const PROGRESS_TYPE = "application/x-ndjson";

type Line = { progress?: ImportProgress; status?: number; body?: unknown };

/** Where each step sits on one bar, so the bar never goes backwards. */
const RANGES: Record<ImportProgress["step"], [number, number]> = {
  sending: [4, 4], reading: [8, 60], matching: [60, 60], sorting: [60, 95], checking: [95, 95],
  saving: [2, 96], finishing: [98, 98],
};

export function progressPercent({ step, done = 0, total = 0 }: ImportProgress): number {
  const [from, to] = RANGES[step];
  return Math.round(from + (to - from) * (total > 0 ? Math.min(1, done / total) : 0));
}

export function progressLabel({ step, done = 0, total = 0 }: ImportProgress): string {
  const count = total > 1 ? ` ${done.toLocaleString("en-AU")} of ${total.toLocaleString("en-AU")}` : "";
  switch (step) {
    case "sending": return "Sending the file";
    case "reading": return count ? `Reading the statement, part${count}` : "Reading the file";
    case "matching": return "Finding the account";
    case "sorting": return count ? `Choosing categories,${count}` : "Choosing categories";
    case "checking": return "Checking for duplicates";
    case "saving": return count ? `Saving${count}` : "Saving";
    case "finishing": return "Finishing up";
  }
}

/** Read a progress response to its end. Throws if it stops before the result arrives. */
export async function readProgress(response: Response, report: Report): Promise<{ status: number; body: unknown }> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) throw new TypeError("The connection closed early.");
    text += value;
    const lines = text.split("\n");
    text = lines.pop()!;
    for (const line of lines) {
      const { progress, status, body }: Line = JSON.parse(line);
      if (progress) report(progress);
      if (status) return { status, body };
    }
  }
}
