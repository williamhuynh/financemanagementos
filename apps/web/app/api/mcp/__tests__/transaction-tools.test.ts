// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getApiContext } from "../../../../lib/api-auth";
import { FakeDatabases } from "../../../../lib/__tests__/helpers/fake-databases";
import { authenticate } from "../../../../lib/mcp/authenticate";
import { requireWorkspacePermission } from "../../../../lib/workspace-guard";
import { DELETE as deleteOne, PATCH as patchOne } from "../../transactions/[id]/route";
import { POST as pairRoute } from "../../transfer-pairs/route";
import { POST as mcp } from "../route";

vi.mock("../../../../lib/api-auth");
vi.mock("../../../../lib/mcp/authenticate");
vi.mock("../../../../lib/workspace-guard");
vi.mock("../../../../lib/rate-limit", async (original) => ({
  ...(await original<typeof import("../../../../lib/rate-limit")>()),
  rateLimit: vi.fn().mockResolvedValue(null),
}));

let db: FakeDatabases;
let role: string;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-12-10T02:00:00.000Z"), toFake: ["Date"] });
  db = new FakeDatabases();
  role = "owner";
  const context = () => ({
    databases: db, config: { databaseId: "db" }, workspaceId: "ws1", user: { $id: "user1" }, currency: "AUD", role,
    source: { app: "Muse" },
  }) as never;
  vi.mocked(authenticate).mockImplementation(async () => context());
  vi.mocked(getApiContext).mockImplementation(async () => context());
  vi.mocked(requireWorkspacePermission).mockResolvedValue(undefined as never);
  await saved("t1", "2026-12-01", "GROCER", "-50.25", "Groceries");
});
afterEach(() => vi.useRealTimers());

const saved = (id: string, date: string, description: string, amount: string, category = "Uncategorised", extra: object = {}) =>
  db.createDocument("db", "transactions", id, {
    workspace_id: "ws1", date, description, amount, category_name: category, currency: "AUD",
    direction: amount.startsWith("-") ? "debit" : "credit", account_name: "Everyday", source_account: "Everyday",
    source_owner: "Sam", ...extra,
  });

async function rpc(method: string, params: object) {
  const response = await mcp(new Request("https://money.example/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  const body = await response.text();
  return JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body).result;
}
async function call(name: string, args: object) {
  const { content, isError } = await rpc("tools/call", { name, arguments: args });
  return isError ? { error: content[0].text as string } : JSON.parse(content[0].text);
}
const rows = () => db.all("transactions");
const coffee = { date: "2026-12-05", amount: "-4.50", description: "Coffee", account: "cash" };
const add = (transactions: object[], extra: object = {}) => call("add_transactions", { transactions, ...extra });

describe("adding transactions", () => {
  it("saves cash and account transactions, and records who did it", async () => {
    const { added } = await add([
      { ...coffee, category: "food", notes: "with Al" },
      { date: "2026-12-06", amount: "1000", description: "Refund", account: "everyday" },
    ]);
    expect(added).toMatchObject([
      { amount: "-4.50", account: "Cash", category: "Food", notes: "with Al" },
      { amount: "1000.00", account: "Everyday", category: "Uncategorised" },
    ]);
    expect(rows().find((doc) => doc.$id === added[0].transaction_id)).toMatchObject({
      workspace_id: "ws1", source_account: "Cash", account_name: "Cash", direction: "debit", needs_review: false, is_transfer: false,
    });
    expect(rows().find((doc) => doc.$id === added[1].transaction_id)).toMatchObject({
      source_owner: "Sam", direction: "credit", needs_review: true,
    });
    expect(db.all("audit_logs")).toMatchObject([{ action: "create", summary: "Added 2 transactions (through Muse)" }]);
  });

  it("adds nothing when called again, but keeps identical rows that are new", async () => {
    expect((await add([coffee, coffee])).added).toHaveLength(2);
    expect(await add([coffee, coffee])).toMatchObject({ added: [], skipped_already_saved: [{ description: "Coffee" }, {}] });
    const third = await add([coffee, coffee, { ...coffee, description: "COFFEE!" }]);
    expect([third.added.length, third.skipped_already_saved.length]).toEqual([1, 2]);
    expect((await add([coffee], { allow_duplicates: true })).added).toHaveLength(1);
  });

  it("recognises a saved row that stores its direction separately", async () => {
    await saved("old", "05/12/2026", "Lunch", "12.00", "Food", { direction: "debit" });
    expect((await add([{ ...coffee, account: "Everyday", description: "lunch", amount: "-12" }])).added).toEqual([]);
  });

  it("saves nothing when any row is wrong", async () => {
    for (const [wrong, message] of [
      [{ account: "Evryday" }, /Everyday/], [{ category: "Fod" }, /Food/], [{ date: "2026-12-20" }, /future/],
      [{ date: "2026-02-31" }, /real date/], [{ amount: "0.00" }, /zero/],
    ] as const) {
      expect((await add([coffee, { ...coffee, ...wrong }])).error, JSON.stringify(wrong)).toMatch(message);
    }
    expect(await add([{ ...coffee, amount: "$4.50" }])).toHaveProperty("error");
    expect(rows()).toHaveLength(1);
    expect((await add([{ ...coffee, account: "Holiday" }], { new_account: true })).added[0].account).toBe("Holiday");
  });
});

describe("changing transactions", () => {
  it("sets a category, keeps the transfer mark in step, and says what it was", async () => {
    expect(await call("update_transactions", { transaction_ids: ["t1", "t1"], category: "transfer" })).toEqual({
      updated: 1, category: "Transfer", before: [{ transaction_id: "t1", description: "GROCER", category: "Groceries" }],
    });
    expect(rows()[0]).toMatchObject({ category_name: "Transfer", is_transfer: true, needs_review: false });
    await call("update_transactions", { transaction_ids: ["t1"], category: "Groceries" });
    expect(rows()[0]).toMatchObject({ category_name: "Groceries", is_transfer: false });
    expect((await call("update_transactions", { transaction_ids: ["t1"], category: "Nope" })).error).toContain("Groceries");
  });

  it("deletes with transfer pairs, and returns what was there", async () => {
    await db.createDocument("db", "transfer_pairs", "p1", { workspace_id: "ws1", from_transaction_id: "x", to_transaction_id: "t1" });
    const { deleted } = await call("delete_transactions", { transaction_ids: ["t1"] });
    expect(deleted).toMatchObject([{ date: "2026-12-01", amount: "-50.25", description: "GROCER", account: "Everyday" }]);
    expect([rows(), db.all("transfer_pairs")]).toEqual([[], []]);
  });

  it("changes nothing when one is missing or in another workspace", async () => {
    await saved("theirs", "2026-12-01", "THEIRS", "-1.00", "Food", { workspace_id: "ws2" });
    const ids = { transaction_ids: ["t1", "theirs"] };
    expect((await call("delete_transactions", ids)).error).toContain("theirs");
    expect((await call("update_transactions", { ...ids, category: "Food" })).error).toContain("theirs");
    expect(rows()).toMatchObject([{ category_name: "Groceries" }, { category_name: "Food" }]);
  });

  it("gives the app's own screens the same checks", async () => {
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    const request = (method: string, body?: object) => new Request("https://money.example", { method, body: body && JSON.stringify(body) });
    expect((await patchOne(request("PATCH", {}), params("t1"))).status).toBe(400);
    expect((await patchOne(request("PATCH", { category: "Food" }), params("t1"))).status).toBe(200);
    expect(rows()[0]).toMatchObject({ category_name: "Food" });
    expect((await deleteOne(request("DELETE"), params("nope"))).status).toBe(404);
    expect((await pairRoute(request("POST", { fromId: "t1", toId: "nope" }))).status).toBe(404);
    expect((await deleteOne(request("DELETE"), params("t1"))).status).toBe(200);
  });
});

describe("transfers", () => {
  const range = { from: "2026-11-01", to: "2026-11-30" };
  const card = { account_name: "Card", source_account: "Card" };
  beforeEach(async () => {
    await saved("out", "2026-11-19", "AMEX", "-300.00");
    await saved("in", "2026-11-18", "THANK YOU", "300.00", "Uncategorised", card);
  });
  const match = (from: string, to: string) =>
    call("match_transfers", { pairs: [{ from_transaction_id: from, to_transaction_id: to }] });

  it("suggests, matches once, leaves both out of spending, and unmatches", async () => {
    const found = await call("find_transfers", range);
    expect(found).toMatchObject({
      suggestions: [{ from: { transaction_id: "out" }, to: { transaction_id: "in" }, days_apart: 1, ambiguous: false }], matched: [],
    });
    const { matched: [{ pair_id }] } = await match("out", "in");
    expect((await match("out", "in")).matched).toMatchObject([{ pair_id, already_matched: true }]);
    expect(db.all("transfer_pairs")).toHaveLength(1);
    expect(await call("find_transfers", range)).toMatchObject({ suggestions: [], matched: [{ pair_id, to: { transaction_id: "in" } }] });
    const month = { from_month: "2026-11", to_month: "2026-11" };
    expect((await call("get_spending", month)).months[0]).toMatchObject({ spending: "0.00", by_category: [] });
    expect((await call("unmatch_transfers", { pair_ids: [pair_id] })).unmatched).toHaveLength(1);
    expect(db.all("transfer_pairs")).toEqual([]);
  });

  it("only suggests the same amount and currency, in another account, within five days", async () => {
    await db.deleteDocument("db", "transactions", "in");
    await saved("same", "2026-11-19", "X", "300.00");
    await saved("late", "2026-11-25", "X", "300.00", "Food", card);
    await saved("usd", "2026-11-19", "X", "300.00", "Food", { ...card, currency: "USD" });
    await saved("near", "2026-11-19", "X", "300.01", "Food", card);
    expect((await call("find_transfers", range)).suggestions).toEqual([]);
  });

  it("uses each transaction once, nearest first, and says when it could be another", async () => {
    await saved("in2", "2026-11-19", "OTHER", "300.00", "Uncategorised", card);
    expect((await call("find_transfers", range)).suggestions).toMatchObject([{ to: { transaction_id: "in2" }, ambiguous: true }]);
    expect((await call("find_transfers", { from: "2026-01-01", to: "2028-01-01" })).error).toContain("year");
  });

  it("refuses a pair that is backwards, already used, or not here", async () => {
    await saved("in2", "2026-11-19", "OTHER", "300.00", "Uncategorised", card);
    await saved("theirs", "2026-11-19", "X", "300.00", "Food", { workspace_id: "ws2" });
    expect((await match("in", "out")).error).toContain("money out");
    expect((await match("out", "theirs")).error).toContain("not found");
    expect((await match("out", "out")).error).toContain("one transfer");
    await match("out", "in");
    expect((await match("out", "in2")).error).toContain("already matched");
    expect(db.all("transfer_pairs")).toHaveLength(1);
    await db.createDocument("db", "transfer_pairs", "p2", { workspace_id: "ws2", from_transaction_id: "a", to_transaction_id: "b" });
    expect((await call("unmatch_transfers", { pair_ids: ["p2"] })).error).toContain("not found");
  });
});

it("offers each role only what it may do", async () => {
  const names = async () => ((await rpc("tools/list", {})).tools as { name: string }[]).map(({ name }) => name);
  role = "editor";
  expect(await names()).toEqual(expect.arrayContaining(["add_transactions", "update_transactions", "find_transfers", "match_transfers"]));
  expect(await names()).not.toEqual(expect.arrayContaining(["delete_transactions"]));
  expect(await names()).not.toEqual(expect.arrayContaining(["unmatch_transfers"]));
  role = "viewer";
  expect((await names()).filter((name) => /transactions|transfers/.test(name)).sort()).toEqual(["find_transfers", "search_transactions"]);
});
