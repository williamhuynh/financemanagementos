import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CatchUpClient from "../CatchUpClient";
import { apiFetch } from "../../../../lib/api-fetch";
import type { ReviewScreenshot } from "../../../../lib/imports/balances";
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

const screenshot = (balance: Partial<ReviewScreenshot["balances"][number]> = {}, questions: ReviewScreenshot["questions"] = []): ReviewScreenshot => ({
  id: "s1", fileName: "super.jpg", institution: "Banksia Super", questions,
  balances: [{
    index: 0, label: "Your balance", valueCents: 1_200_000, currency: "", date: "2026-11-30", assetId: "a1", assetSure: true,
    previous: { valueCents: 1_100_000, currency: "AUD", date: "2026-10-31" },
    alreadySaved: false, clash: false, bigChange: false, older: false, include: true, ...balance,
  }],
});

let files: ReviewFile[];
let screenshots: ReviewScreenshot[];
let commits: { done: boolean }[];
const calls = () => vi.mocked(apiFetch).mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${url}`);

beforeEach(() => {
  files = [];
  screenshots = [];
  commits = [{ done: true }];
  vi.mocked(apiFetch).mockReset().mockImplementation(async (input, init) => {
    const url = String(input);
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === "/api/import-drafts") return reply({ draft: init?.method === "POST" || files.length + screenshots.length ? { id: "d1" } : null });
    if (url.endsWith("/missing")) {
      return reply({ accounts: [{ name: "Spend", lastDate: "2026-02-28" }], assets: [{ id: "a1", name: "Super", lastDate: "" }] });
    }
    if (url.endsWith("/files")) {
      const file = (init!.body as FormData).get("file") as File;
      if (file.name === "bad.csv") return reply({ error: "No transactions were found in this file." }, 422);
      files.push(reviewFile({ id: file.name, fileName: file.name }));
      return reply({ id: file.name }, 201);
    }
    if (url.endsWith("/commit")) return reply(commits.shift());
    if (url.endsWith("/undo")) return reply({ done: true });
    return reply({
      draft: { id: "d1", status: "open" }, files, screenshots, assets: [{ id: "a1", name: "Super", currency: "AUD" }], approval: "abc", accounts: ["Spend"], categories: ["Food"],
      balanceCount: screenshots.flatMap((shot) => shot.balances).filter((balance) => balance.include).length,
      saveCount: files.flatMap((file) => file.rows).filter((row) => row.include).length,
    });
  });
});

const drop = (...names: string[]) =>
  fireEvent.change(screen.getByLabelText("Add bank exports and screenshots"), { target: { files: names.map((name) => new File(["x"], name)) } });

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

  it("shows a screenshot's old and new value, and saves balances alone", async () => {
    screenshots = [screenshot()];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    expect(await screen.findByText("Was AUD 11,000.00 on 31/10/2026.")).toBeInTheDocument();
    expect(screen.getByLabelText("Value for Your balance")).toHaveValue("12000.00");
    fireEvent.click(screen.getByRole("button", { name: "Save 1 balance" }));
    expect(await screen.findByText("Saved 1 balance.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See assets" })).toHaveAttribute("href", "/assets");
  });

  it("sends a corrected value, and warns about a guess or a big change", async () => {
    screenshots = [screenshot({ assetSure: false, bigChange: true })];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    expect(await screen.findByText(/Check this is the right asset/)).toBeInTheDocument();
    expect(screen.getByText(/big change from last time/)).toBeInTheDocument();
    const value = screen.getByLabelText("Value for Your balance");
    fireEvent.change(value, { target: { value: "12,500" } });
    fireEvent.blur(value);
    await waitFor(() => expect(calls()).toContain("PATCH /api/import-drafts/d1"));
    const patch = vi.mocked(apiFetch).mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch![1]!.body))).toEqual({ fileId: "s1", balances: [{ index: 0, amount: "12,500" }] });
  });

  it("will not save while a screenshot has no asset", async () => {
    screenshots = [screenshot({ assetId: "", include: false }, ["asset"])];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    expect(await screen.findByText(/Which asset is this/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
  });

  it("lists what is still missing, leaving out what is already here", async () => {
    screenshots = [screenshot()];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    expect(await screen.findByText("Last transaction 28/02/2026")).toBeInTheDocument();
    expect(screen.queryByText("No value yet")).not.toBeInTheDocument();
  });

  it("says so when everything is already saved", async () => {
    files = [reviewFile({ rows: [{ ...reviewFile().rows[0], state: "duplicate", include: false }] })];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    expect(await screen.findByRole("button", { name: "Nothing new to save" })).toBeDisabled();
    expect(screen.getByText("0 new, 1 duplicate. Money out 5.00, money in 0.00.")).toBeInTheDocument();
  });

  it("shows how far a save has got", async () => {
    files = [reviewFile()];
    const usual = vi.mocked(apiFetch).getMockImplementation()!;
    let line: (value: unknown) => void = () => {};
    vi.mocked(apiFetch).mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/commit")) return usual(input, init);
      const body = new ReadableStream({
        start(controller) {
          line = (value) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`));
        },
      });
      return new Response(body, { headers: { "Content-Type": "application/x-ndjson" } });
    });
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save 1 transaction" }));
    expect(await screen.findByRole("progressbar", { name: "Saving" })).toBeInTheDocument();
    line({ progress: { step: "saving", done: 325, total: 973 } });
    expect(await screen.findByRole("progressbar", { name: "Saving 325 of 973" })).toBeInTheDocument();
    line({ status: 200, body: { done: true } });
    expect(await screen.findByText("Saved 1 transaction.")).toBeInTheDocument();
  });

  it("says plainly when the connection drops during an upload", async () => {
    const usual = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/files")) throw new TypeError("Failed to fetch");
      return usual(input, init);
    });
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    drop("a.csv");
    expect(await screen.findByText(/The connection dropped/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("gives one shop's rows a category together", async () => {
    const base = { ...reviewFile().rows[0], category: "Uncategorised" };
    files = [reviewFile({ rows: [{ ...base, description: "Kiosk 12" }, { ...base, index: 1, description: "Kiosk 98", date: "2024-07-02" }] })];
    render(<CatchUpClient ownerOptions={["Joint"]} />);
    fireEvent.change(await screen.findByLabelText("Category for every Kiosk 12"), { target: { value: "Food" } });
    await waitFor(() => expect(calls()).toContain("PATCH /api/import-drafts/d1"));
    const patch = vi.mocked(apiFetch).mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patch![1]!.body)).rows).toEqual([{ index: 0, category: "Food" }, { index: 1, category: "Food" }]);
  });

  describe("choosing categories", () => {
    const row = reviewFile().rows[0];
    const patches = () => vi.mocked(apiFetch).mock.calls.filter(([, init]) => init?.method === "PATCH")
      .map(([, init]) => JSON.parse(String(init!.body)));
    const reviews = () => calls().filter((call) => call === "GET /api/import-drafts/d1").length;
    const choose = (shop: string, category: string) =>
      fireEvent.change(screen.getByLabelText(`Category for ${shop}`), { target: { value: category } });
    /** Holds each PATCH until it is answered, then changes what the server holds. */
    const holdPatches = () => {
      const held: ((status?: number) => void)[] = [];
      const usual = vi.mocked(apiFetch).getMockImplementation()!;
      vi.mocked(apiFetch).mockImplementation((input, init) => {
        if (init?.method !== "PATCH") return usual(input, init);
        const { rows } = JSON.parse(String(init.body)) as { rows: { index: number; category: string }[] };
        return new Promise((resolve) => held.push((status = 200) => {
          if (status === 200) {
            files = files.map((file) => ({ ...file, rows: file.rows.map((item) => ({ ...item, ...rows.find(({ index }) => index === item.index) })) }));
          }
          resolve(new Response(JSON.stringify(status === 200 ? { ok: true } : { error: "Unknown category." }), { status }));
        }));
      });
      return held;
    };
    const start = async () => {
      files = [reviewFile({ rows: ["Coffee", "Train", "Books"].map((description, index) => ({ ...row, index, description, category: "Uncategorised" })) })];
      const held = holdPatches();
      render(<CatchUpClient ownerOptions={["Joint"]} />);
      const summary = await screen.findByText("All new transactions (3)");
      const group = summary.closest("details")!;
      group.open = true;
      fireEvent(group, new Event("toggle"));
      await screen.findByLabelText("Category for Coffee");
      return held;
    };

    it("shows each choice at once, without locking or reloading the list", async () => {
      const held = await start();
      choose("Coffee", "Food");
      expect(screen.getByLabelText("Category for Coffee")).toHaveValue("Food");
      expect(screen.getByLabelText("Category for Train")).toBeEnabled();
      choose("Train", "Food");
      choose("Books", "Food");
      expect(patches()).toHaveLength(1);
      held[0]();
      // The two made while the first was on its way go together.
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1]).toEqual({ fileId: "f1", rows: [{ index: 1, category: "Food" }, { index: 2, category: "Food" }] });
      held[1]();
      expect(reviews()).toBe(1);
    });

    it("saves only after every choice has arrived, with a fresh approval", async () => {
      const held = await start();
      choose("Coffee", "Food");
      fireEvent.click(screen.getByRole("button", { name: "Save 3 transactions" }));
      expect(calls().some((call) => call.endsWith("/commit"))).toBe(false);
      held[0]();
      expect(await screen.findByText("Saved 3 transactions.")).toBeInTheDocument();
      expect(reviews()).toBe(2);
    });

    it("does not save when the server holds something else", async () => {
      const held = await start();
      choose("Coffee", "Food");
      held[0]();
      await waitFor(() => expect(files[0].rows[0].category).toBe("Food"));
      files = [{ ...files[0], rows: files[0].rows.slice(0, 2) }];
      fireEvent.click(screen.getByRole("button", { name: "Save 3 transactions" }));
      expect(await screen.findByText(/Something changed since you reviewed this/)).toBeInTheDocument();
      expect(calls().some((call) => call.endsWith("/commit"))).toBe(false);
    });

    it("keeps a choice when a review from before it arrives late", async () => {
      const held = await start();
      choose("Coffee", "Food");
      drop("more.csv");
      expect(await screen.findByRole("button", { name: "Save 4 transactions" })).toBeInTheDocument();
      expect(screen.getAllByLabelText("Category for Coffee")[0]).toHaveValue("Food");
      held[0]();
    });

    it("keeps unsent choices after a failure and sends them with the next one", async () => {
      const held = await start();
      choose("Coffee", "Food");
      held[0](500);
      expect(await screen.findByText(/not saved yet/)).toBeInTheDocument();
      expect(screen.getByLabelText("Category for Coffee")).toHaveValue("Food");
      choose("Train", "Food");
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1].rows).toEqual([{ index: 0, category: "Food" }, { index: 1, category: "Food" }]);
      held[1]();
      await waitFor(() => expect(screen.queryByText(/not saved yet/)).not.toBeInTheDocument());
    });

    it("goes back to the saved category when a choice is refused", async () => {
      const held = await start();
      choose("Coffee", "Food");
      held[0](400);
      expect(await screen.findByText("Unknown category.")).toBeInTheDocument();
      expect(screen.getByLabelText("Category for Coffee")).toHaveValue("Uncategorised");
    });
  });
});
