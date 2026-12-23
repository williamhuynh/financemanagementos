import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CatchUpClient from "../CatchUpClient";
import { apiFetch } from "../../../../lib/api-fetch";
import type { ReviewFile } from "../../../../lib/imports/review";

vi.mock("../../../../lib/api-fetch", () => ({ apiFetch: vi.fn() }));

const reviewFile = (extra: Partial<ReviewFile> = {}): ReviewFile => ({
  id: "f1", fileName: "bank.csv", fileType: "csv", account: "Spend", owner: "Joint", accountSure: true,
  mapping: null, signFrom: "detected", balanceCheck: "ok", questions: [], warnings: [], sample: null,
  rows: [{
    index: 0, date: "2024-07-01", description: "Coffee", amountCents: -500, category: "Food",
    categoryConfident: true, state: "new", include: true,
  }],
  ...extra,
});

let files: ReviewFile[];
let commits: { done: boolean }[];
const calls = () => vi.mocked(apiFetch).mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${url}`);

beforeEach(() => {
  files = [];
  commits = [{ done: true }];
  vi.mocked(apiFetch).mockReset().mockImplementation(async (input, init) => {
    const url = String(input);
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === "/api/import-drafts") return reply({ draft: init?.method === "POST" || files.length ? { id: "d1" } : null });
    if (url.endsWith("/files")) {
      const file = (init!.body as FormData).get("file") as File;
      if (file.name === "bad.csv") return reply({ error: "No transactions were found in this file." }, 422);
      files.push(reviewFile({ id: file.name, fileName: file.name }));
      return reply({ id: file.name }, 201);
    }
    if (url.endsWith("/commit")) return reply(commits.shift());
    if (url.endsWith("/undo")) return reply({ done: true });
    return reply({
      draft: { id: "d1", status: "open" }, files, approval: "abc", accounts: ["Spend"], categories: ["Food"],
      saveCount: files.flatMap((file) => file.rows).filter((row) => row.include).length,
    });
  });
});

const drop = (...names: string[]) =>
  fireEvent.change(screen.getByLabelText("Add bank exports"), { target: { files: names.map((name) => new File(["x"], name)) } });

describe("CatchUpClient", () => {
  it("reads several files, and one failure does not stop the rest", async () => {
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    drop("a.csv", "bad.csv", "b.csv");
    expect(await screen.findByText("No transactions were found in this file.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Save 2 transactions" })).toBeEnabled();
    expect(calls().filter((call) => call === "POST /api/import-drafts")).toHaveLength(1);
  });

  it("keeps save off until questions are answered", async () => {
    files = [reviewFile({ account: "", accountSure: false, questions: ["account"] })];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    expect(await screen.findByText("1 file needs an answer first.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save 1 transaction" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Which account is this?"), { target: { value: "Spend" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(calls()).toContain("PATCH /api/import-drafts/d1"));
  });

  it("continues a long save, then offers undo", async () => {
    files = [reviewFile()];
    commits = [{ done: false }, { done: true }];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save 1 transaction" }));
    expect(await screen.findByText("Saved 1 transaction.")).toBeInTheDocument();
    expect(calls().filter((call) => call.endsWith("/commit"))).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Removed 1 transaction.")).toBeInTheDocument();
  });

  it.each([
    [-500, "Money out", "in"], [-500, "Money in", "out"], [500, "Money out", "out"], [500, "Money in", "in"],
  ])("asks which way %i goes, and %s means positive is %s", async (amountCents, button, positiveMeans) => {
    files = [reviewFile({ questions: ["sign"], rows: [{ ...reviewFile().rows[0], amountCents }] })];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    expect(await screen.findByText('Is "Coffee" for 5.00 money out or money in?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(calls()).toContain("PATCH /api/import-drafts/d1"));
    const patch = vi.mocked(apiFetch).mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch![1]!.body))).toEqual({ fileId: "f1", positiveMeans });
  });

  it("says so when everything is already saved", async () => {
    files = [reviewFile({ rows: [{ ...reviewFile().rows[0], state: "duplicate", include: false }] })];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    expect(await screen.findByRole("button", { name: "Nothing new to save" })).toBeDisabled();
    expect(screen.getByText("0 new, 1 already saved. Money out 5.00, money in 0.00.")).toBeInTheDocument();
  });
});
