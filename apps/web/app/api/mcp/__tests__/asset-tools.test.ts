// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getApiContext } from "../../../../lib/api-auth";
import { FakeDatabases } from "../../../../lib/__tests__/helpers/fake-databases";
import { fetchHomeCurrencyRate } from "../../../../lib/fx";
import { authenticate } from "../../../../lib/mcp/authenticate";
import type { ApiContext } from "../../../../lib/workspace-types";
import { DELETE as deleteAssetRoute, PATCH as updateAssetRoute } from "../../assets/[id]/route";
import { POST as createAssetRoute } from "../../assets/route";
import { DELETE as deleteValueRoute } from "../../assets/values/[id]/route";
import { POST as createValuesRoute } from "../../assets/values/route";
import { POST as mcp } from "../route";

vi.mock("../../../../lib/mcp/authenticate");
vi.mock("../../../../lib/api-auth");
vi.mock("../../../../lib/workspace-guard");
vi.mock("../../../../lib/fx");
vi.mock("../../../../lib/rate-limit", async (original) => ({
  ...(await original<typeof import("../../../../lib/rate-limit")>()),
  rateLimit: vi.fn().mockResolvedValue(null),
}));

let db: FakeDatabases;
let ctx: ApiContext;

const put = (collection: string, id: string, data: object) => db.createDocument("db", collection, id, { workspace_id: "ws1", ...data });
const values = () => db.all("asset_values");
const live = (collection: string) => db.all(collection).filter((doc) => !doc.deleted_at);

beforeEach(async () => {
  // 11 December in Sydney, still the 10th in UTC.
  vi.useFakeTimers({ now: new Date("2026-12-10T20:00:00.000Z"), toFake: ["Date"] });
  db = new FakeDatabases();
  ctx = {
    databases: db, config: { databaseId: "db", endpoint: "", projectId: "", apiKey: "" }, workspaceId: "ws1", role: "owner",
    user: { $id: "user1", email: "a@example.com", name: "A" }, plan: "free", featureOverrides: "[]", currency: "AUD",
    source: { app: "Muse" },
  };
  vi.mocked(authenticate).mockImplementation(async () => ctx);
  vi.mocked(getApiContext).mockImplementation(async () => ctx);
  vi.mocked(fetchHomeCurrencyRate).mockImplementation(async (from) =>
    from === "AUD" ? { rate: 1, source: "local" } : { rate: 1.5, source: "test" });
  vi.spyOn(console, "error").mockImplementation(() => {});

  await put("assets", "fund", { name: "Banksia Super", type: "superannuation", owner: "Joint", currency: "AUD", status: "active" });
  await put("assets", "us", { name: "Wattle US", type: "shares", owner: "Sam", currency: "USD", status: "active" });
  await put("assets", "sold", { name: "Old Car", type: "property", owner: "Joint", currency: "AUD", status: "disposed" });
  await put("assets", "theirs", { workspace_id: "ws2", name: "Not yours", type: "cash", currency: "AUD", status: "active" });
  await put("asset_values", "v1", {
    asset_id: "fund", asset_name: "Banksia Super", value: "10000", original_value: "10000", currency: "AUD",
    recorded_at: "2026-09-01T12:00:00.000Z", notes: "statement",
  });
  await put("asset_values", "v9", { workspace_id: "ws2", asset_id: "theirs", value: "5", recorded_at: "2026-09-01T12:00:00.000Z" });
});
afterEach(() => vi.useRealTimers());

async function rpc(method: string, params: object) {
  const response = await mcp(new Request("https://money.example/api/mcp", {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  const body = await response.text();
  return JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body).result;
}
async function call(name: string, args: object) {
  const { content, isError } = await rpc("tools/call", { name, arguments: args });
  return isError ? { error: content[0].text as string } : JSON.parse(content[0].text);
}
const save = (...items: object[]) => call("update_asset_values", { values: items });

describe("adding an asset", () => {
  const car = { name: "Blue Car", type: "property", value: { amount: "15000.00", date: "2026-12-01" } };

  it("saves it with its first value, and a retry adds nothing", async () => {
    const { asset_id, value } = await call("add_asset", car);
    expect(value).toEqual({ amount: "15000.00", currency: "AUD" });
    expect(live("assets").find((doc) => doc.$id === asset_id)).toMatchObject({
      workspace_id: "ws1", name: "Blue Car", type: "property", owner: "Joint", currency: "AUD", status: "active",
    });
    expect(values().find((doc) => doc.asset_id === asset_id)).toMatchObject({
      value: "15000.00", value_aud: "15000.00", source: "manual", recorded_at: "2026-12-01T12:00:00.000Z",
    });
    expect((await call("add_asset", { ...car, name: "blue car" })).error).toContain(asset_id);
    expect(live("assets").filter((doc) => /blue car/i.test(String(doc.name)))).toHaveLength(1);
    expect(await call("add_asset", { ...car, allow_duplicate: true })).toHaveProperty("asset_id");
  });

  it("adds nothing when the first value cannot be used", async () => {
    vi.mocked(fetchHomeCurrencyRate).mockRejectedValue(new Error("Rates are down."));
    const before = db.all("assets").length;
    expect(await call("add_asset", { ...car, currency: "USD" })).toEqual({ error: "Rates are down." });
    expect((await call("add_asset", { ...car, value: { amount: "1", date: "2027-01-01" } })).error).toContain("future");
    expect(db.all("assets")).toHaveLength(before);
    expect(values()).toHaveLength(2);
  });

  it("keeps to the plan's limit, without counting deleted or disposed assets", async () => {
    await put("assets", "gone", { name: "Gone", type: "cash", status: "active", deleted_at: "2026-01-01" });
    for (let i = 0; i < 6; i += 1) expect(await call("add_asset", { name: `Extra ${i}`, type: "cash" })).toHaveProperty("asset_id");
    expect((await call("add_asset", { name: "One more", type: "cash" })).error).toContain("limit");
  });
});

describe("changing an asset", () => {
  it("reports what it was before", async () => {
    const { previous, now } = await call("update_asset", { asset_id: "fund", name: "Banksia Growth", owner: "Sam" });
    expect(previous).toMatchObject({ name: "Banksia Super", owner: "Joint", type: "superannuation" });
    expect(now).toMatchObject({ name: "Banksia Growth", owner: "Sam", type: "superannuation" });
    expect(db.all("audit_logs").at(-1)).toMatchObject({ action: "update", resource_id: "fund", user_id: "user1" });
    expect(db.all("audit_logs").at(-1)?.summary).toContain("through Muse");
  });

  it("disposes and brings back", async () => {
    const { now } = await call("update_asset", { asset_id: "fund", status: "disposed", disposed_on: "2026-11-30" });
    expect(now).toMatchObject({ status: "disposed", disposed_on: "2026-11-30" });
    expect((await save({ asset_id: "fund", amount: "1" })).error).toContain("disposed");
    await call("update_asset", { asset_id: "fund", status: "active" });
    expect(db.all("assets")[0]).toMatchObject({ status: "active", disposed_at: "" });
  });

  it("refuses an empty change and a date without a disposal", async () => {
    expect(await call("update_asset", { asset_id: "fund" })).toEqual({ error: "No updates provided." });
    expect(await call("update_asset", { asset_id: "fund", disposed_on: "2026-11-30" })).toHaveProperty("error");
  });

  it("deletes it with its values, once", async () => {
    expect(await call("delete_asset", { asset_id: "fund" })).toMatchObject({ deleted: { name: "Banksia Super" }, values_deleted: 1 });
    expect(live("assets").map((doc) => doc.$id)).not.toContain("fund");
    expect(live("asset_values").map((doc) => doc.$id)).toEqual(["v9"]);
    expect((await call("delete_asset", { asset_id: "fund" })).error).toContain("not found");
  });
});

describe("saving values", () => {
  it("defaults to today in Sydney, and shows the previous value", async () => {
    expect(await save({ asset_id: "fund", amount: "10500.50", notes: "from Sam" })).toEqual({
      saved: 1,
      values: [{
        asset_id: "fund", asset: "Banksia Super", amount: "10500.50", currency: "AUD", date: "2026-12-11",
        previous: { amount: "10000.00", currency: "AUD", date: "2026-09-01" },
      }],
    });
    const doc = values().at(-1)!;
    expect(doc).toMatchObject({ workspace_id: "ws1", source: "manual", notes: "from Sam", recorded_at: "2026-12-10T20:00:00.000Z" });
    expect(doc).not.toHaveProperty("draft_id");
  });

  it("skips a value already saved for that day, and lets a correction win", async () => {
    const item = { asset_id: "fund", amount: "10500.00", date: "2026-12-01" };
    await save(item);
    const again = await save(item);
    expect(again).toMatchObject({ saved: 0, values: [{ skipped: expect.any(String) }] });
    await save({ ...item, amount: "10600.00" });
    const { values: history } = await call("get_asset_history", { asset_id: "fund" });
    expect(history.map((value: { amount: string }) => value.amount)).toEqual(["10600.00", "10500.00", "10000"]);
    // Going back to the first figure is a change, not a repeat.
    expect((await save(item)).saved).toBe(1);
    // The same figure on another day is new too.
    expect((await save({ ...item, date: "2026-12-02" })).saved).toBe(1);
  });

  it("keeps US dollar assets in US dollars, and converts a figure given in another currency", async () => {
    await save({ asset_id: "us", amount: "100.00", date: "2026-12-01" });
    expect(values().at(-1)).toMatchObject({ value: "100.00", currency: "USD", value_aud: "150.00", fx_rate: "1.5" });
    await save({ asset_id: "us", amount: "300.00", date: "2026-12-02", currency: "AUD" });
    expect(values().at(-1)).toMatchObject({ value: "200.00", currency: "USD", value_aud: "300.00" });
  });

  it("saves nothing when any value is wrong", async () => {
    const good = { asset_id: "fund", amount: "1.00", date: "2026-12-01" };
    for (const bad of [
      { asset_id: "nope", amount: "1" }, { asset_id: "theirs", amount: "1" }, { asset_id: "sold", amount: "1" },
      { asset_id: "us", amount: "1", date: "2026-12-20" }, { asset_id: "us", amount: "1", date: "2026-02-31" },
      { asset_id: "us", amount: "-1" }, { asset_id: "us", amount: "about 5" }, { ...good, amount: "2.00" },
    ]) expect(await save(good, bad), JSON.stringify(bad)).toHaveProperty("error");
    vi.mocked(fetchHomeCurrencyRate).mockRejectedValue(new Error("Rates are down."));
    expect(await save(good, { asset_id: "us", amount: "1" })).toHaveProperty("error");
    expect(values()).toHaveLength(2);
  });
});

describe("history", () => {
  it("lists newest first within a range, and deletes one value", async () => {
    await save({ asset_id: "fund", amount: "11000.00", date: "2026-10-01" });
    const all = await call("get_asset_history", { asset_id: "fund" });
    expect(all).toMatchObject({ matches: 2, asset: { name: "Banksia Super" } });
    expect(all.values.map((value: { date: string }) => value.date)).toEqual(["2026-10-01", "2026-09-01"]);
    expect(all.values[1]).toEqual({ value_id: "v1", amount: "10000", currency: "AUD", date: "2026-09-01", notes: "statement" });
    expect((await call("get_asset_history", { asset_id: "fund", from: "2026-09-15", limit: 1 })).matches).toBe(1);

    expect(await call("delete_asset_value", { value_id: "v1" })).toMatchObject({ deleted: { amount: "10000", asset: "Banksia Super" } });
    expect((await call("delete_asset_value", { value_id: "v1" })).error).toContain("not found");
    expect((await call("get_asset_history", { asset_id: "fund" })).matches).toBe(1);
  });
});

describe("access", () => {
  it("cannot see or change another workspace", async () => {
    const before = JSON.stringify([db.all("assets"), values()]);
    for (const [name, args] of [
      ["update_asset", { asset_id: "theirs", name: "Mine" }], ["delete_asset", { asset_id: "theirs" }],
      ["get_asset_history", { asset_id: "theirs" }], ["delete_asset_value", { value_id: "v9" }],
    ] as const) expect((await call(name, args)).error, name).toContain("not found");
    expect(JSON.stringify([db.all("assets"), values()])).toBe(before);
  });

  it("offers only what a role allows", async () => {
    const mine = ["add_asset", "update_asset", "delete_asset", "update_asset_values", "get_asset_history", "delete_asset_value"];
    const offered = async (role: ApiContext["role"]) => {
      ctx.role = role;
      const names = (await rpc("tools/list", {})).tools.map((tool: { name: string }) => tool.name);
      return mine.filter((name) => names.includes(name));
    };
    expect(await offered("owner")).toEqual(mine);
    expect(await offered("editor")).toEqual(["add_asset", "update_asset", "update_asset_values", "get_asset_history"]);
    expect(await offered("viewer")).toEqual(["get_asset_history"]);
  });
});

describe("the app's own routes", () => {
  const send = (body?: object) => new Request("http://localhost/api", { method: "POST", body: body && JSON.stringify(body) });
  const params = (id: string) => ({ params: Promise.resolve({ id }) });

  it("still add, change, value and delete", async () => {
    const created = await createAssetRoute(send({ name: "Banksia Super", type: "superannuation", owner: "" }));
    expect([created.status, await created.json()]).toEqual([200, { ok: true }]);
    const saved = await createValuesRoute(send({
      recordedAt: "2026-12-01T03:00:00.000Z", items: [{ assetId: "us", assetName: "Wattle US", assetType: "shares", value: 10, currency: "usd" }],
    }));
    expect(await saved.json()).toEqual({ ok: true, created: 1 });
    expect(values().at(-1)).toMatchObject({ value: "10", currency: "USD", value_aud: "15", source: "manual", recorded_at: "2026-12-01T03:00:00.000Z" });
    expect((await updateAssetRoute(send({ status: "disposed", disposedAt: "2026-12-01T00:00:00.000Z" }), params("us"))).status).toBe(200);
    expect(db.all("assets")[1]).toMatchObject({ status: "disposed", disposed_at: "2026-12-01T00:00:00.000Z" });
    expect(await (await deleteValueRoute(send(), params("v1"))).json()).toEqual({ ok: true });
    expect(await (await deleteAssetRoute(send(), params("us"))).json()).toEqual({ ok: true });
  });

  it("still answer with the right error", async () => {
    expect((await createAssetRoute(send({ name: "" }))).status).toBe(400);
    expect((await updateAssetRoute(send({}), params("us"))).status).toBe(400);
    expect((await updateAssetRoute(send({ name: "x" }), params("theirs"))).status).toBe(404);
    expect((await deleteValueRoute(send(), params("v9"))).status).toBe(404);
    vi.mocked(fetchHomeCurrencyRate).mockRejectedValue(new Error("Rates are down."));
    const failed = await createValuesRoute(send({ items: [{ assetName: "A", assetType: "cash", value: 1 }] }));
    expect([failed.status, await failed.json()]).toEqual([502, { error: "Rates are down." }]);
  });
});
