// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getApiContext } from "../../../../lib/api-auth";
import { FakeDatabases } from "../../../../lib/__tests__/helpers/fake-databases";
import { authenticate } from "../../../../lib/mcp/authenticate";
import { requireWorkspacePermission } from "../../../../lib/workspace-guard";
import { POST as commitCash } from "../../cash-logs/commit/route";
import { DELETE as removeCategory, PATCH as changeCategory } from "../../categories/[id]/route";
import { POST as mcp } from "../route";

vi.mock("../../../../lib/api-auth");
vi.mock("../../../../lib/workspace-guard");
vi.mock("../../../../lib/mcp/authenticate");
vi.mock("../../../../lib/data", async (original) => ({
  ...(await original<typeof import("../../../../lib/data")>()),
  buildMonthlySnapshotPayload: vi.fn(async (workspace_id: string, month: string) => ({ workspace_id, month, income_total: "1" })),
}));
vi.mock("../../../../lib/rate-limit", async (original) => ({
  ...(await original<typeof import("../../../../lib/rate-limit")>()),
  rateLimit: vi.fn().mockResolvedValue(null),
}));

let db: FakeDatabases;
let role: string;
const context = () => ({
  databases: db, config: { databaseId: "db" }, workspaceId: "ws1", user: { $id: "user1" }, currency: "AUD", role, plan: "pro",
  source: { app: "Muse" },
}) as never;

beforeEach(async () => {
  db = new FakeDatabases();
  role = "owner";
  vi.mocked(authenticate).mockImplementation(async () => context());
  vi.mocked(getApiContext).mockImplementation(async () => context());
  vi.mocked(requireWorkspacePermission).mockResolvedValue(undefined as never);
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const [id, name, group] of [["c1", "Food", "expense"], ["c2", "Gifts In", "income"], ["c3", "Uncategorised", ""], ["c4", "Fuel", "expense"]]) {
    await db.createDocument("db", "categories", id, { workspace_id: "ws1", name, group });
  }
  await db.createDocument("db", "categories", "theirs", { workspace_id: "ws2", name: "Boats", group: "expense" });
});

async function send(method: string, params: object) {
  const response = await mcp(new Request("https://money.example/api/mcp", {
    method: "POST",
    headers: { host: "money.example", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  const body = await response.text();
  return JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body);
}
async function call(name: string, args: object = {}) {
  const { result, error } = await send("tools/call", { name, arguments: args });
  if (error || result.isError) return { error: error?.message ?? result.content[0].text };
  return JSON.parse(result.content[0].text);
}
const addTransaction = (id: string, category_name: string, extra: object = {}) =>
  db.createDocument("db", "transactions", id, { workspace_id: "ws1", import_id: "i1", category_name, amount: "-5", ...extra });
const history = () => db.all("audit_logs").map((doc) => doc.summary);
const routeRequest = (body: object) => new Request("https://money.example/", { method: "POST", body: JSON.stringify(body) });

describe("categories", () => {
  it("renames a category with its transactions, only in this workspace", async () => {
    for (let i = 0; i < 130; i += 1) await addTransaction(`t${i}`, "Food");
    await addTransaction("other", "Food", { workspace_id: "ws2" });
    expect(await call("update_category", { name: "food", new_name: "Eating out" })).toMatchObject({
      before: { name: "Food" }, now: { name: "Eating out", group: "expense" }, transactions_updated: 130,
    });
    expect(db.all("transactions").filter((doc) => doc.category_name === "Food").map((doc) => doc.$id)).toEqual(["other"]);
    expect(history()).toEqual(['Updated category "Food" (now "Eating out") (through Muse)']);
  });

  it("moves transactions before deleting, and flags those left uncategorised", async () => {
    await addTransaction("t1", "Fuel");
    expect(await call("delete_category", { name: "Fuel", move_to: "nowhere" })).toHaveProperty("error");
    expect(await call("delete_category", { name: "Fuel", move_to: "fuel" })).toHaveProperty("error");
    expect(await call("delete_category", { name: "Fuel", move_to: "uncategorised" })).toMatchObject({
      transactions_moved: 1, moved_to: "Uncategorised",
    });
    expect(db.all("transactions")[0]).toMatchObject({ category_name: "Uncategorised", needs_review: true });
  });

  it("protects built-in names, duplicates and other workspaces", async () => {
    for (const [tool, args] of [
      ["add_category", { name: "transfer", group: "expense" }], ["add_category", { name: "FOOD", group: "expense" }],
      ["update_category", { name: "Uncategorised", new_name: "Misc" }], ["update_category", { name: "Food", new_name: "fuel" }],
      ["delete_category", { name: "Uncategorised", move_to: "Food" }], ["update_category", { name: "Boats", new_name: "Ships" }],
    ] as const) expect(await call(tool, args), JSON.stringify(args)).toHaveProperty("error");
    expect(await call("add_category", { name: "Pets", group: "expense" })).toEqual({ added: { name: "Pets", group: "expense" } });
  });

  it("answers the Categories page as before", async () => {
    await addTransaction("t1", "Food");
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    expect(await (await changeCategory(routeRequest({ name: "Meals" }), params("c1"))).json()).toEqual({ ok: true, renamed_count: 1 });
    expect((await changeCategory(routeRequest({ name: "X" }), params("theirs"))).status).toBe(404);
    expect((await changeCategory(routeRequest({ name: "Fuel" }), params("c1"))).status).toBe(409);
    expect(await (await removeCategory(routeRequest({ remap_to: "Fuel" }), params("c1"))).json()).toEqual({ ok: true, remapped_count: 1 });
  });
});

describe("cash notes", () => {
  const note = (id: string, extra: object = {}) => db.createDocument("db", "cash_logs", id, {
    workspace_id: "ws1", text: "eggs 5, card 20", date: "2026-12-01", month: "2026-12", status: "draft", source: "text", isIncome: false, ...extra,
  });
  const items = [{ description: "Eggs", amount: "5.10", category: "food" }, { description: "Birthday", amount: "20", category: "Gifts In" }];

  it("saves the items once, with money in or out from the category", async () => {
    await note("n1");
    expect((await call("list_cash_notes")).notes).toEqual([{ note_id: "n1", date: "2026-12-01", text: "eggs 5, card 20", money_in: false }]);
    expect(await call("save_cash_note", { note_id: "n1", items })).toMatchObject({ saved: 2 });
    expect(db.all("transactions")).toMatchObject([
      { amount: "-5.10", direction: "debit", category_name: "Food", account_name: "Cash", date: "2026-12-01" },
      { amount: "20.00", direction: "credit", category_name: "Gifts In" },
    ]);
    expect(await call("save_cash_note", { note_id: "n1", items })).toHaveProperty("error");
    expect((await call("list_cash_notes")).notes).toEqual([]);
  });

  it("does not mark a note done when an item fails, and a retry adds only what is missing", async () => {
    await note("n1");
    let failures = 1;
    db.beforeCreate = (collection, id) => {
      if (collection === "transactions" && id === "n1_1" && failures-- > 0) throw new Error("dropped");
    };
    expect(await call("save_cash_note", { note_id: "n1", items })).toHaveProperty("error");
    expect(db.all("cash_logs")[0].status).toBe("draft");
    expect(await call("save_cash_note", { note_id: "n1", items })).toMatchObject({ saved: 1 });
    expect(db.all("transactions")).toHaveLength(2);
  });

  it("cannot touch another workspace's note, from the app or a tool", async () => {
    await note("n2", { workspace_id: "ws2" });
    expect(await call("save_cash_note", { note_id: "n2", items })).toHaveProperty("error");
    expect(await call("delete_cash_note", { note_id: "n2" })).toHaveProperty("error");
    const body = { processed: [{ logId: "n2", items: [{ description: "Eggs", amount: 5, category: "Food" }] }] };
    expect((await commitCash(routeRequest(body))).status).toBe(404);
    expect(db.all("cash_logs")[0].status).toBe("draft");
  });
});

describe("months, imports and history", () => {
  it("closes and reopens a month", async () => {
    expect(await call("reopen_month", { month: "2026-11" })).toHaveProperty("error");
    await call("close_month", { month: "2026-11" });
    await call("close_month", { month: "2026-11", notes: "again" });
    expect((await call("list_months")).months).toMatchObject([{ month: "2026-11", status: "closed", notes: "again" }]);
    expect(await call("reopen_month", { month: "2026-11" })).toEqual({ month: "2026-11", status: "open" });
    expect(await call("close_month", { month: "2099-01" })).toHaveProperty("error");
  });

  it("deletes one imported file with its transactions", async () => {
    const file = { file_name: "a.csv", source_account: "Everyday", row_count: 1, uploaded_at: "2026-12-01" };
    await db.createDocument("db", "imports", "i1", { workspace_id: "ws1", ...file });
    await db.createDocument("db", "imports", "i2", { workspace_id: "ws2", ...file });
    await addTransaction("t1", "Food");
    await addTransaction("t2", "Food", { import_id: "" });
    expect((await call("list_imports")).imports).toMatchObject([{ import_id: "i1", file_name: "a.csv", rows: 1 }]);
    expect(await call("delete_import", { import_id: "i2" })).toHaveProperty("error");
    expect(await call("delete_import", { import_id: "i1" })).toMatchObject({ done: true, transactions_deleted: 1 });
    expect(db.all("transactions").map((doc) => doc.$id)).toEqual(["t2"]);
    expect((await call("recent_changes")).changes).toMatchObject([
      { by_you: true, summary: 'Deleted import "a.csv" (1 transaction) (through Muse)' },
    ]);
  });

  it("offers managing tools only to those who can use them", async () => {
    const names = async () => (await send("tools/list", {})).result.tools.map((tool: { name: string }) => tool.name);
    role = "editor";
    expect(await names()).not.toEqual(expect.arrayContaining(["add_category"]));
    expect(await names()).not.toEqual(expect.arrayContaining(["delete_import"]));
    role = "viewer";
    const { result } = await send("tools/list", {});
    expect(result.tools.every((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint)).toBe(true);
  });
});
