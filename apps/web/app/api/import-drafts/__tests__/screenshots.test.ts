// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getApiContext } from "../../../../lib/api-auth";
import { requireWorkspacePermission } from "../../../../lib/workspace-guard";
import { FakeDatabases } from "../../../../lib/__tests__/helpers/fake-databases";
import type { Missing } from "../../../../lib/imports/missing";
import type { Review } from "../../../../lib/imports/review";
import { POST as start } from "../route";
import { DELETE as remove, GET as review, PATCH as update } from "../[id]/route";
import { POST as addFile } from "../[id]/files/route";
import { POST as commit } from "../[id]/commit/route";
import { POST as undo } from "../[id]/undo/route";
import { GET as missing } from "../missing/route";

vi.mock("../../../../lib/api-auth");
vi.mock("../../../../lib/workspace-guard");
vi.mock("../../../../lib/audit");
vi.mock("../../../../lib/rate-limit", async (original) => ({
  ...(await original<typeof import("../../../../lib/rate-limit")>()),
  rateLimit: vi.fn().mockResolvedValue(null),
}));

type Seen = { label: string; amount: string; currency?: string | null; date?: string | null };
let db: FakeDatabases;
/** What the AI reads, the choice it makes per balance, and the USD to AUD rate. */
let seen: { institution: string | null; balances: Seen[] };
let choices: Record<string, string>;
let audPerUsd: number | null;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-10T02:00:00.000Z"), toFake: ["Date"] });
  db = new FakeDatabases();
  seen = { institution: "Banksia Super", balances: [{ label: "Your balance", amount: "$12,000.00" }] };
  choices = {};
  audPerUsd = 1.5;
  vi.mocked(getApiContext).mockImplementation(async () => ({
    databases: db, config: { databaseId: "db" }, workspaceId: "ws1", user: { $id: "user1" }, currency: "AUD",
  }) as never);
  vi.mocked(requireWorkspacePermission).mockResolvedValue(undefined as never);
  vi.stubEnv("OPENROUTER_API_KEY", "test-key");
  vi.stubEnv("OPEN_EXCHANGE_RATES_APP_ID", "test-id");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/chat/completions")) {
      const balances = seen.balances.map((item) => ({ currency: null, date: null, ...item }));
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ ...seen, balances }) } }] });
    }
    if (url.endsWith("/decisions")) {
      return Response.json({ answers: Object.fromEntries(Object.entries(choices).map(([id, choice]) =>
        [id, { type: "choice", choice, probabilities: { [choice]: 0.95 } }])) });
    }
    return audPerUsd ? Response.json({ rates: { AUD: audPerUsd } }) : new Response("", { status: 500 });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const BASE = "http://localhost/api/import-drafts";
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (method: string, body: unknown) => new Request(BASE, { method, body: JSON.stringify(body) });
const asset = (id: string, name: string, extra: object = {}) =>
  db.createDocument("db", "assets", id, { workspace_id: "ws1", name, type: "superannuation", currency: "AUD", status: "active", ...extra });
const value = (id: string, assetId: string, amount: string, recordedAt: string, extra: object = {}) =>
  db.createDocument("db", "asset_values", id, {
    workspace_id: "ws1", asset_id: assetId, value: amount, original_value: amount, currency: "AUD", recorded_at: recordedAt, ...extra,
  });
const newDraft = async () => (await (await start(json("POST", {}))).json()).draft.id as string;
const drop = (id: string, today = "2026-12-10", bytes = [0xff, 0xd8, 0xff, 0xe0]) => {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], "shot.jpg"));
  form.append("today", today);
  return addFile(new Request(BASE, { method: "POST", body: form }), params(id));
};
const look = async (id: string) => (await (await review(new Request(BASE), params(id))).json()) as Review;
const change = async (id: string, balances: object[], shot = 0) =>
  update(json("PATCH", { fileId: (await look(id)).screenshots[shot].id, balances }), params(id));
const save = async (id: string) => commit(json("POST", { approval: (await look(id)).approval }), params(id));
const written = () => db.all("asset_values").filter((doc) => doc.draft_id);

/** Drop a screenshot, set its first balance to an asset, and save. */
async function importShot(assetId: string) {
  const id = await newDraft();
  await drop(id);
  await change(id, [{ index: 0, assetId }]);
  expect((await save(id)).status).toBe(200);
  return id;
}

describe("screenshots", () => {
  it("suggests the one asset named after the app when the AI is unsure, but not for several balances", async () => {
    await asset("sch", "Charles Schwab US", { type: "shares", currency: "USD" });
    await asset("sup", "Sam Super");
    seen = { institution: "Schwab", balances: [{ label: "Total Value", amount: "$12,000.00" }] };
    const one = await newDraft();
    await drop(one);
    expect((await look(one)).screenshots[0]).toMatchObject({ questions: [], balances: [{ assetId: "sch", assetSure: false }] });

    seen.balances.push({ label: "Joint", amount: "$500.00" });
    await drop(one, "2026-12-10", [0xff, 0xd8, 0xff, 0xe1]);
    const second = (await look(one)).screenshots.find((shot) => shot.balances.length === 2);
    expect(second!.balances.map((balance) => balance.assetId)).toEqual(["", ""]);
  });

  it("asks which asset, saves it once, and undo removes only what was added", async () => {
    await asset("sup", "Sam Super");
    await value("v1", "sup", "11000", "2026-10-31T02:00:00.000Z");
    const id = await newDraft();
    expect((await drop(id)).status).toBe(201);
    const before = await look(id);
    expect(before.screenshots[0]).toMatchObject({ questions: ["asset"], balances: [{ valueCents: 1_200_000, date: "2026-12-10" }] });
    expect((await save(id)).status).toBe(409);

    await change(id, [{ index: 0, assetId: "sup" }]);
    expect((await look(id)).screenshots[0]).toMatchObject({
      questions: [], balances: [{ include: true, bigChange: false, previous: { valueCents: 1_100_000, date: "2026-10-31" } }],
    });
    await expect((await save(id)).json()).resolves.toEqual({ done: true, saved: 0, balances: 1 });
    expect(written()).toEqual([expect.objectContaining({
      workspace_id: "ws1", asset_id: "sup", asset_name: "Sam Super", value: "12000.00", value_aud: "12000.00",
      currency: "AUD", recorded_at: "2026-12-10T02:00:00.000Z", source: "screenshot",
    })]);
    expect(db.all("import_draft_files")).toHaveLength(0);

    expect((await undo(json("POST", {}), params(id))).status).toBe(200);
    expect(db.all("asset_values").map((doc) => doc.$id)).toEqual(["v1"]);
  });

  it("remembers the asset, and skips a value that is already saved", async () => {
    await asset("sup", "Sam Super");
    await importShot("sup");
    const id = await newDraft();
    await drop(id);
    const next = await look(id);
    expect(next.screenshots[0]).toMatchObject({
      questions: [], balances: [{ assetId: "sup", assetSure: true, alreadySaved: true, include: false }],
    });
    expect(next.balanceCount).toBe(0);
    expect((await save(id)).status).toBe(409);
  });

  it("tells two people's accounts at one fund apart by value, and says it is a guess", async () => {
    await asset("a", "Sam Super");
    await asset("b", "Alex Super");
    await importShot("a");
    seen.balances[0].amount = "50,000.00";
    await importShot("b");
    seen.balances[0].amount = "12,500.00";
    const id = await newDraft();
    await drop(id);
    expect((await look(id)).screenshots[0].balances[0]).toMatchObject({ assetId: "a", assetSure: false });
  });

  it("matches by name, then by AI, and leaves the rest unsaved", async () => {
    await asset("loan", "Home Loan", { type: "liability" });
    await asset("shares", "Gumtree portfolio", { type: "shares" });
    choices = { b1: "a0", b2: "none" };
    seen = { institution: "Wattle Bank", balances: [
      { label: "Home Loan", amount: "-$400,000.00" }, { label: "Portfolio value", amount: "5,000" }, { label: "Total", amount: "1" },
    ] };
    const id = await newDraft();
    await drop(id);
    const next = await look(id);
    expect(next.screenshots[0].balances.map((item) => [item.assetId, item.assetSure, item.valueCents])).toEqual([
      ["loan", true, 40_000_000], ["shares", false, 500_000], ["", false, 100],
    ]);
    expect(next.balanceCount).toBe(2);
  });

  it("uses the date shown, but never one in the future", async () => {
    seen.balances = [
      { label: "One", amount: "1", date: "2026-11-30" }, { label: "Two", amount: "2", date: "2027-11-30" }, { label: "Three", amount: "3" },
    ];
    const id = await newDraft();
    await drop(id, "2026-12-09");
    expect((await look(id)).screenshots[0].balances.map((item) => item.date)).toEqual(["2026-11-30", "2026-12-09", "2026-12-09"]);
  });

  it("saves in the asset's own currency, converting when the screenshot uses another", async () => {
    await asset("us", "US Shares", { currency: "USD", type: "shares" });
    await asset("sup", "Sam Super");
    seen.balances = [{ label: "US Shares", amount: "100" }, { label: "Sam Super", amount: "200", currency: "USD" }];
    const id = await newDraft();
    await drop(id);
    await save(id);
    expect(written().map((doc) => [doc.asset_id, doc.value, doc.currency, doc.value_aud, doc.fx_rate])).toEqual([
      ["us", "100.00", "USD", "150.00", "1.5"], ["sup", "300.00", "AUD", "300.00", "1"],
    ]);
  });

  it("saves nothing when an exchange rate is unavailable, and can be tried again", async () => {
    await asset("us", "US Shares", { currency: "USD" });
    seen.balances = [{ label: "US Shares", amount: "100" }];
    const id = await newDraft();
    await drop(id);
    audPerUsd = null;
    expect((await save(id)).status).toBe(409);
    expect(written()).toHaveLength(0);
    audPerUsd = 1.5;
    expect((await save(id)).status).toBe(200);
  });

  it("asks when two balances go to one asset on one day", async () => {
    await asset("sup", "Sam Super");
    seen.balances = [{ label: "Sam Super", amount: "10" }, { label: "Cash part", amount: "4" }];
    const id = await newDraft();
    await drop(id);
    await change(id, [{ index: 1, assetId: "sup" }]);
    expect((await look(id)).screenshots[0].questions).toEqual(["asset"]);
    expect((await save(id)).status).toBe(409);
    await change(id, [{ index: 1, assetId: "" }]);
    expect((await save(id)).status).toBe(200);
    expect(written()).toHaveLength(1);
  });

  it("makes a correction on the same day the latest value", async () => {
    await asset("sup", "Sam Super");
    await value("v1", "sup", "11000", "2026-12-09T20:00:00.000Z");
    const id = await newDraft();
    await drop(id, "2026-12-09");
    await change(id, [{ index: 0, assetId: "sup" }]);
    await save(id);
    expect(written()[0].recorded_at).toBe("2026-12-09T20:00:00.001Z");
  });

  it("finishes an interrupted save without writing twice", async () => {
    await asset("a", "Sam Super");
    await asset("b", "Alex Super");
    seen.balances = [{ label: "Sam Super", amount: "10" }, { label: "Alex Super", amount: "20" }];
    const id = await newDraft();
    await drop(id);
    db.beforeCreate = (collection, docId) => {
      if (collection === "asset_values" && docId.endsWith("_b1")) throw new Error("connection lost");
    };
    expect((await save(id)).status).toBe(500);
    db.beforeCreate = null;
    await expect((await save(id)).json()).resolves.toMatchObject({ done: true, balances: 2 });
    expect(written().map((doc) => doc.value)).toEqual(["10.00", "20.00"]);
  });

  it("rejects bad corrections and assets from elsewhere", async () => {
    await asset("other", "Not ours", { workspace_id: "ws2" });
    await asset("old", "Sold", { status: "disposed" });
    const id = await newDraft();
    await drop(id);
    for (const bad of [{ assetId: "other" }, { assetId: "old" }, { amount: "lots" }, { date: "2027-01-31" }]) {
      expect((await change(id, [{ index: 0, ...bad }])).status).toBe(400);
    }
    expect((await look(id)).assets).toEqual([]);
  });

  it("explains a picture with no balances, and can remove a screenshot", async () => {
    const id = await newDraft();
    await drop(id);
    const url = `${BASE}?file=${(await look(id)).screenshots[0].id}`;
    expect((await remove(new Request(url, { method: "DELETE" }), params(id))).status).toBe(200);
    expect((await look(id)).screenshots).toEqual([]);
    seen.balances = [];
    const reply = await drop(id);
    expect(reply.status).toBe(422);
    await expect(reply.json()).resolves.toEqual({ error: "No balances were found in this screenshot." });
  });

  it("lists accounts and assets with nothing in the last 30 days", async () => {
    await asset("fresh", "Fresh");
    await asset("stale", "Stale");
    await asset("never", "Never");
    await asset("sold", "Sold", { status: "disposed" });
    await value("v1", "fresh", "1", "2026-12-01T00:00:00.000Z");
    await value("v2", "stale", "1", "2026-05-03T00:00:00.000Z");
    await value("v3", "stale", "1", "2026-12-01T00:00:00.000Z", { deleted_at: "2026-12-02" });
    for (const [i, [name, date]] of [["Spend", "2026-02-27"], ["Spend", "2026-02-28"], ["Bills", "2026-12-05"], ["Closed", "2024-01-01"]].entries()) {
      await db.createDocument("db", "transactions", `t${i}`, { workspace_id: "ws1", source_account: name, date, amount: "-1", description: "x" });
    }
    const result = (await (await missing(new Request(BASE))).json()) as Missing;
    expect(result.accounts).toEqual([{ name: "Spend", lastDate: "2026-02-28" }]);
    expect(result.assets.map((item) => [item.name, item.lastDate])).toEqual([["Never", ""], ["Stale", "2026-05-03"]]);
  });
});
