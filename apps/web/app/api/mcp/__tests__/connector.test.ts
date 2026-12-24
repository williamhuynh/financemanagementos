// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabasesClient, getApiContext, getServerConfig, loadWorkspaceContext } from "../../../../lib/api-auth";
import { FakeDatabases } from "../../../../lib/__tests__/helpers/fake-databases";
import { removeUserConnections } from "../../../../lib/mcp/oauth";
import { requireWorkspacePermission } from "../../../../lib/workspace-guard";
import { POST as approve } from "../../oauth/approve/route";
import { POST as register } from "../../oauth/register/route";
import { POST as token } from "../../oauth/token/route";
import { DELETE as disconnect, GET as connections } from "../connections/route";
import { POST as mcp } from "../route";

vi.mock("../../../../lib/api-auth");
vi.mock("../../../../lib/workspace-guard");
vi.mock("../../../../lib/audit");
vi.mock("../../../../lib/rate-limit", async (original) => ({
  ...(await original<typeof import("../../../../lib/rate-limit")>()),
  rateLimit: vi.fn().mockResolvedValue(null),
}));
const appwriteUser = vi.hoisted(() => ({ status: true }));
vi.mock("node-appwrite", async (original) => ({
  ...(await original<typeof import("node-appwrite")>()),
  Users: class { get = async (id: string) => ({ $id: id, email: "a@example.com", name: "A", status: appwriteUser.status }); },
}));

const ORIGIN = "https://money.example";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(50);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const HOUR = 60 * 60 * 1000;

let db: FakeDatabases;
let role: string | null;
/** Who is signed in to Tandemly in the browser. */
let browser: { user: string; workspace: string };

const context = (user: string, workspaceId: string) => ({
  databases: db, config: { databaseId: "db" }, workspaceId, user: { $id: user }, currency: "AUD", role,
}) as never;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-10T02:00:00.000Z"), toFake: ["Date"] });
  db = new FakeDatabases();
  role = "owner";
  appwriteUser.status = true;
  browser = { user: "user1", workspace: "ws1" };
  vi.mocked(getServerConfig).mockReturnValue({ endpoint: "http://a/v1", projectId: "p", databaseId: "db", apiKey: "k" });
  vi.mocked(createDatabasesClient).mockImplementation(() => db as never);
  vi.mocked(getApiContext).mockImplementation(async () => context(browser.user, browser.workspace));
  vi.mocked(loadWorkspaceContext).mockImplementation(async (_config, user, workspaceId) => {
    if (!role) throw new Error("User not member of active workspace");
    return context(user.$id, workspaceId);
  });
  vi.mocked(requireWorkspacePermission).mockResolvedValue(undefined as never);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const headers = { host: "money.example" };
const accessQuery = (extra: Record<string, string> = {}) => new URLSearchParams({
  response_type: "code", client_id: "claude", redirect_uri: CALLBACK, state: "s1",
  code_challenge: CHALLENGE, code_challenge_method: "S256", resource: `${ORIGIN}/api/mcp`, ...extra,
}).toString();
const allow = (query = accessQuery(), workspaceId = browser.workspace) => approve(new Request(`${ORIGIN}/api/oauth/approve`, {
  method: "POST", headers, body: JSON.stringify({ query, workspaceId }),
}));
const getCode = async (query?: string) =>
  new URL((await (await allow(query)).json()).redirectTo).searchParams.get("code")!;
const askToken = (form: Record<string, string>) => token(new Request(`${ORIGIN}/api/oauth/token`, {
  method: "POST", headers, body: new URLSearchParams({ client_id: "claude", ...form }),
}));
const swap = (code: string, extra: Record<string, string> = {}) =>
  askToken({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, code_verifier: VERIFIER, ...extra });
const refresh = (refresh_token: string) => askToken({ grant_type: "refresh_token", refresh_token });
const connect = async () => (await (await swap(await getCode())).json()) as { access_token: string; refresh_token: string };

const rpc = (accessToken: string | null, method: string, params: object = {}) => mcp(new Request(`${ORIGIN}/api/mcp`, {
  method: "POST",
  headers: {
    ...headers, "content-type": "application/json", accept: "application/json, text/event-stream",
    ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
}));
/** Replies come as JSON or as a single server-sent event. */
async function result(response: Response) {
  const body = await response.text();
  return JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body).result;
}
async function call(accessToken: string, name: string, args: object = {}) {
  const { content, isError } = await result(await rpc(accessToken, "tools/call", { name, arguments: args }));
  return isError ? { error: content[0].text as string } : JSON.parse(content[0].text);
}

const introduce = (redirect_uris: string[], client_name?: string) =>
  register(new Request(ORIGIN, { method: "POST", body: JSON.stringify({ redirect_uris, client_name }) }));

describe("connecting any app", () => {
  const MUSE = "https://agent.example/mcp/callback";
  const newApp = async (uris = [MUSE], name = "Muse") => (await (await introduce(uris, name)).json()).client_id as string;

  it("connects, renews, is listed by name, and can be disconnected", async () => {
    const client_id = await newApp();
    const code = await getCode(accessQuery({ client_id, redirect_uri: MUSE }));
    const response = await swap(code, { client_id, redirect_uri: MUSE });
    expect(response.status).toBe(200);
    const first = await response.json();
    const renewed = await askToken({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id });
    const { access_token, refresh_token } = await renewed.json();
    expect((await rpc(access_token, "tools/list")).status).toBe(200);

    const claude = await connect();
    const { connections: list } = await (await connections(new Request(ORIGIN))).json();
    const muse = list.find(({ app }: { app: string }) => app === "Muse");
    await disconnect(new Request(`${ORIGIN}/?id=${muse.id}`, { method: "DELETE" }));
    expect((await rpc(access_token, "tools/list")).status).toBe(401);
    expect((await askToken({ grant_type: "refresh_token", refresh_token, client_id })).status).toBe(400);
    expect((await rpc(claude.access_token, "tools/list")).status).toBe(200);
  });

  it("gives an app no access to another app's code or tokens", async () => {
    const client_id = await newApp();
    const other = await newApp(["https://other.example/cb"], "Other");
    const query = accessQuery({ client_id, redirect_uri: MUSE });
    expect((await swap(await getCode(query), { client_id: other, redirect_uri: MUSE })).status).toBe(400);
    expect((await swap(await getCode(query), { redirect_uri: MUSE })).status).toBe(400);
    const { refresh_token } = await (await swap(await getCode(query), { client_id, redirect_uri: MUSE })).json();
    expect((await askToken({ grant_type: "refresh_token", refresh_token, client_id: other })).status).toBe(400);
    expect((await refresh(refresh_token)).status).toBe(400);
    expect((await askToken({ grant_type: "refresh_token", refresh_token, client_id })).status).toBe(200);
  });

  it("only sends a code to an address the app registered", async () => {
    const client_id = await newApp();
    for (const redirect_uri of [CALLBACK, "https://evil.example/", `${MUSE}/more`, `${MUSE}?x=1`]) {
      expect((await allow(accessQuery({ client_id, redirect_uri }))).status, redirect_uri).toBe(400);
    }
    const local = await newApp(["http://127.0.0.1/cb"]);
    expect((await allow(accessQuery({ client_id: local, redirect_uri: "http://127.0.0.1:5123/cb" }))).status).toBe(200);
    expect((await allow(accessQuery({ client_id: local, redirect_uri: "http://127.0.0.1:5123/other" }))).status).toBe(400);
  });

  it("lets an app that asks for a client ID use the shared one, named after its site", async () => {
    const shared = { client_id: "tandemly", redirect_uri: MUSE };
    const { access_token } = await (await swap(await getCode(accessQuery(shared)), shared)).json();
    expect((await rpc(access_token, "tools/list")).status).toBe(200);
    expect((await (await connections(new Request(ORIGIN))).json()).connections[0].app).toBe("agent.example");
    for (const redirect_uri of ["javascript://x/%0aalert(1)", "http://agent.example/cb", ""]) {
      expect((await allow(accessQuery({ ...shared, redirect_uri }))).status, redirect_uri).toBe(400);
    }
    const other = { ...shared, redirect_uri: "https://other.example/cb" };
    expect((await swap(await getCode(accessQuery(shared)), other)).status).toBe(400);
  });

  it("does not hold a request open to wait for changes", async () => {
    const { access_token } = await connect();
    const meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const response = await mcp(new Request(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: {
        ...headers, "content-type": "application/json", accept: "application/json, text/event-stream",
        authorization: `Bearer ${access_token}`, "mcp-protocol-version": "2026-07-28", "mcp-method": "subscriptions/listen",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "subscriptions/listen", params: { _meta: meta, notifications: { toolsListChanged: true } },
      }),
    }));
    expect(await response.text()).toContain("Subscription limit reached");
  });

  it("refuses a changed or made-up client ID", async () => {
    const [, signature] = (await newApp()).split(".");
    const forged = Buffer.from(JSON.stringify(["Muse", ["https://evil.example/"]])).toString("base64url");
    for (const client_id of [`${forged}.${signature}`, forged, `${forged}.`, "", "x.y"]) {
      expect((await allow(accessQuery({ client_id, redirect_uri: "https://evil.example/" }))).status).toBe(400);
      expect((await askToken({ grant_type: "refresh_token", refresh_token: "x", client_id })).status).toBe(401);
    }
  });

  it("still renews a Claude connection made before other apps were allowed", async () => {
    const { refresh_token } = await connect();
    for (const doc of db.all("mcp_tokens")) await db.updateDocument("db", "mcp_tokens", doc.$id, { details: null });
    expect((await refresh(refresh_token)).status).toBe(200);
  });

  it("accepts an app's own scheme, and nothing a browser could run", async () => {
    for (const uri of ["cursor://anysphere.cursor-mcp/oauth/callback", "http://[::1]:80/cb", "https://a.example/cb?x=1"]) {
      expect((await introduce([uri])).status, uri).toBe(201);
    }
    for (const uri of [
      "javascript://x/%0aalert(1)", "JavaScript://x/%0aalert(1)", "javascript:alert(1)", "data://text/html,x", "file:///etc/passwd",
      "http://agent.example/cb", "http://localhost:80@evil.example/callback", "http://localhost.evil.example/callback",
      "https://good.example@evil.example/", "https://a.example/#x", " https://a.example/", "https://a.example/\n", "nonsense", "",
    ]) expect((await introduce([MUSE, uri])).status, uri).toBe(400);
    expect((await introduce([])).status).toBe(400);
  });

  it("cleans up the name an app gives itself", async () => {
    const name = async (given?: string) => (await (await introduce([MUSE], given)).json()).client_name;
    expect(await name("Mu\u202ese\n\n  AI")).toBe("Mu se AI");
    expect(await name("x".repeat(200))).toHaveLength(40);
    expect(await name("\u200b")).toBe("An app");
    expect(await name()).toBe("An app");
  });
});

describe("connecting Claude", () => {
  it("keeps its fixed ID, only for its own addresses", async () => {
    expect((await (await introduce([CALLBACK])).json()).client_id).toBe("claude");
    for (const uri of [CALLBACK, "http://localhost:3118/callback", "http://127.0.0.1:9/callback"]) {
      expect((await allow(accessQuery({ redirect_uri: uri }))).status).toBe(200);
    }
    for (const uri of [
      "https://evil.example/api/mcp/auth_callback", "https://claude.ai.evil.example/api/mcp/auth_callback",
      "https://claude.ai/api/mcp/auth_callback?next=https://evil.example", "http://localhost:80@evil.example/callback",
      "http://localhost.evil.example/callback", "https://claude.ai/other", "javascript:alert(1)",
    ]) expect((await allow(accessQuery({ redirect_uri: uri }))).status, uri).toBe(400);
  });

  it("refuses an access request that is not complete and exact", async () => {
    const wrong: Record<string, string>[] = [
      { redirect_uri: "https://evil.example/" }, { client_id: "other" }, { response_type: "token" },
      { code_challenge: "" }, { code_challenge_method: "plain" }, { resource: "https://other.example/api/mcp" },
    ];
    for (const extra of wrong) expect((await allow(accessQuery(extra))).status, JSON.stringify(extra)).toBe(400);
    expect(db.all("mcp_tokens")).toHaveLength(0);
  });

  it("refuses when the user switched workspace after the page loaded", async () => {
    expect((await allow(accessQuery(), "ws2")).status).toBe(409);
  });

  it("returns to Claude with the state it sent, then gives tokens", async () => {
    const url = new URL((await (await allow()).json()).redirectTo);
    expect(url.origin + url.pathname).toBe(CALLBACK);
    expect(url.searchParams.get("state")).toBe("s1");
    expect(url.searchParams.get("iss")).toBe(ORIGIN);
    const response = await swap(url.searchParams.get("code")!);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const tokens = await response.json();
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect((await rpc(tokens.access_token, "tools/list")).status).toBe(200);
  });

  it("never stores a usable token", async () => {
    const code = await getCode();
    const tokens = await (await swap(code)).json();
    const stored = JSON.stringify([...db.collections]);
    for (const secret of [code, tokens.access_token, tokens.refresh_token]) expect(stored).not.toContain(secret);
  });

  it("accepts a code once, from the same caller, for five minutes", async () => {
    const code = await getCode();
    const results = await Promise.all([swap(code), swap(code)]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 400]);
    expect((await swap(await getCode(), { code_verifier: "x".repeat(50) })).status).toBe(400);
    expect((await swap(await getCode(), { redirect_uri: "http://localhost:1/callback" })).status).toBe(400);
    const old = await getCode();
    later(6 * 60 * 1000);
    expect(await (await swap(old)).json()).toEqual({ error: "invalid_grant" });
    expect(db.all("mcp_connections")).toHaveLength(1);
  });

  it("does not accept one kind of token as another", async () => {
    const tokens = await connect();
    expect((await rpc(tokens.refresh_token, "tools/list")).status).toBe(401);
    expect((await refresh(tokens.access_token)).status).toBe(400);
    expect((await rpc(await getCode(), "tools/list")).status).toBe(401);
  });

  it("renews access, and allows a retry just after", async () => {
    const first = await connect();
    later(HOUR + 1000);
    expect((await rpc(first.access_token, "tools/list")).status).toBe(401);
    const second = await (await refresh(first.refresh_token)).json();
    expect((await rpc(second.access_token, "tools/list")).status).toBe(200);
    later(5000);
    expect((await refresh(first.refresh_token)).status).toBe(200);
  });

  it("ends the connection when an old refresh token is used again later", async () => {
    const first = await connect();
    const second = await (await refresh(first.refresh_token)).json();
    later(2 * 60 * 1000);
    expect((await refresh(first.refresh_token)).status).toBe(400);
    expect((await rpc(second.access_token, "tools/list")).status).toBe(401);
    expect((await refresh(second.refresh_token)).status).toBe(400);
  });

  it("clears out expired tokens", async () => {
    let tokens = await connect();
    for (let day = 0; day < 5; day += 1) {
      later(25 * HOUR);
      tokens = await (await refresh(tokens.refresh_token)).json();
    }
    expect(db.all("mcp_tokens").length).toBeLessThanOrEqual(4);
  });
});

describe("access", () => {
  it("tells an unknown caller where to sign in", async () => {
    const response = await rpc(null, "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`);
  });

  it("stops at once when the user disconnects, and only for their own connection", async () => {
    const tokens = await connect();
    const list = async () => (await (await connections(new Request(ORIGIN))).json()).connections;
    const [{ id, app }] = await list();
    expect(app).toBe("Claude");
    const remove = () => disconnect(new Request(`${ORIGIN}/?id=${id}`, { method: "DELETE" }));

    browser = { user: "user2", workspace: "ws1" };
    expect(await list()).toEqual([]);
    expect((await remove()).status).toBe(404);
    expect((await rpc(tokens.access_token, "tools/list")).status).toBe(200);

    browser = { user: "user1", workspace: "ws1" };
    expect((await remove()).status).toBe(200);
    expect((await rpc(tokens.access_token, "tools/list")).status).toBe(401);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
    expect(db.all("mcp_tokens")).toHaveLength(0);
  });

  it("stops when the user leaves the workspace, is blocked, or changes password", async () => {
    const { access_token } = await connect();
    role = null;
    expect((await rpc(access_token, "tools/list")).status).toBe(401);
    role = "owner";
    appwriteUser.status = false;
    expect((await rpc(access_token, "tools/list")).status).toBe(401);
    appwriteUser.status = true;
    expect((await rpc(access_token, "tools/list")).status).toBe(200);
    await removeUserConnections(db as never, "db", "user1");
    expect((await rpc(access_token, "tools/list")).status).toBe(401);
  });

  it("offers only the tools a role allows", async () => {
    const { access_token } = await connect();
    const names = async () => (await result(await rpc(access_token, "tools/list"))).tools.map((tool: { name: string }) => tool.name);
    const reads = [
      "whats_missing", "list_accounts_and_assets", "get_spending", "search_transactions", "find_transfers", "get_asset_history",
      "list_categories", "list_months", "list_cash_notes", "list_imports", "recent_changes",
    ];
    const writes = [
      "add_file_to_import", "propose_balances", "review_import", "update_import", "remove_from_import", "save_import",
      "add_transactions", "update_transactions", "match_transfers", "add_asset", "update_asset", "update_asset_values",
    ];
    const deletes = [
      "undo_import", "delete_transactions", "unmatch_transfers", "delete_asset", "delete_asset_value", "delete_cash_note", "delete_import",
    ];
    const manages = ["add_category", "update_category", "delete_category", "close_month", "reopen_month", "save_cash_note"];
    for (const [as, expected] of [
      ["owner", [...reads, ...writes, ...deletes, ...manages]], ["editor", [...reads, ...writes]], ["viewer", reads],
    ] as const) {
      role = as;
      expect((await names()).sort(), as).toEqual([...expected].sort());
    }
    const denied = await rpc(access_token, "tools/call", { name: "save_import", arguments: { approval: "x" } });
    expect(await denied.text()).toMatch(/not found/i);
  });

  it("labels every tool, and marks the ones that change records", async () => {
    const { access_token } = await connect();
    const { tools } = await result(await rpc(access_token, "tools/list"));
    for (const tool of tools) expect(tool.annotations.title, tool.name).toBeTruthy();
    expect(tools.filter((tool: { annotations: { destructiveHint: boolean } }) => tool.annotations.destructiveHint)
      .map((tool: { name: string }) => tool.name)).toEqual([
        "save_import", "undo_import", "update_transactions", "delete_transactions", "match_transfers", "unmatch_transfers",
        "update_asset", "delete_asset", "update_asset_values", "delete_asset_value", "update_category", "delete_category",
        "close_month", "reopen_month", "delete_cash_note", "delete_import",
      ]);
  });
});

describe("tools", () => {
  let access: string;
  const transaction = (id: string, date: string, description: string, amount: string, category: string, extra: object = {}) =>
    db.createDocument("db", "transactions", id, {
      workspace_id: "ws1", date, description, amount, category_name: category, currency: "AUD",
      direction: amount.startsWith("-") ? "debit" : "credit", account_name: "Everyday", source_account: "Everyday", ...extra,
    });
  beforeEach(async () => {
    access = (await connect()).access_token;
    await db.createDocument("db", "assets", "a1", { workspace_id: "ws1", name: "Banksia Super", type: "superannuation", currency: "AUD", status: "active" });
    await db.createDocument("db", "assets", "other", { workspace_id: "ws2", name: "Not yours", type: "cash", currency: "AUD", status: "active" });
    await db.createDocument("db", "asset_values", "v1", {
      workspace_id: "ws1", asset_id: "a1", value: "10000", original_value: "10000", currency: "AUD", recorded_at: "2026-09-01T12:00:00.000Z",
    });
  });
  const balance = { label: "Your balance", amount: "$10,500.00", date: "2026-12-09", asset_id: "a1" };
  const propose = (extra: object = {}) => call(access, "propose_balances", { source: "Banksia", balances: [{ ...balance, ...extra }] });
  const saved = () => db.all("asset_values").filter((doc) => doc.draft_id);

  it("lists what is missing in this workspace only", async () => {
    expect(await call(access, "whats_missing")).toEqual({
      accounts: [], assets: [{ asset_id: "a1", name: "Banksia Super", last_value: "2026-09-01" }],
    });
  });

  it("proposes, saves after approval, and undoes", async () => {
    const review = await propose();
    expect(review.import).toMatchObject({ balances_to_save: 1, status: "waiting for approval" });
    expect(review.balances[0].balances[0]).toMatchObject({ amount: "10500.00", asset: "Banksia Super", will_be_saved: true });
    expect(saved()).toHaveLength(0);

    expect(await call(access, "save_import", { approval: "guess" })).toEqual({ error: expect.stringContaining("changed") });
    expect(saved()).toHaveLength(0);
    const done = await call(access, "save_import", { approval: review.import.approval });
    expect(done).toMatchObject({ done: true, balances: 1 });
    expect(saved()).toMatchObject([{ asset_id: "a1", value: "10500.00", workspace_id: "ws1" }]);

    expect(await call(access, "review_import")).toEqual({ import: null, last_saved_import_id: done.import_id });
    expect(await call(access, "undo_import", { import_id: done.import_id })).toEqual({ done: true });
    expect(saved()).toHaveLength(0);
  });

  it("does not save a review that changed after the user saw it", async () => {
    const { import: { approval }, balances: [{ file_id }] } = await propose();
    await call(access, "update_import", { fileId: file_id, balances: [{ index: 0, amount: "99999" }] });
    expect(await call(access, "save_import", { approval })).toHaveProperty("error");
    expect(saved()).toHaveLength(0);
  });

  it("does not add the same proposal twice", async () => {
    await propose({ asset_id: undefined });
    const review = await propose();
    expect(review.balances).toHaveLength(1);
    expect(review.balances[0].balances[0].asset_id).toBe("a1");
  });

  it("refuses another workspace's asset, an unreadable amount and a future date", async () => {
    expect(await propose({ asset_id: "other" })).toEqual({ error: "Unknown asset." });
    expect(await propose({ amount: "about ten" })).toHaveProperty("error");
    expect(await propose({ date: "2027-02-01" })).toHaveProperty("error");
    expect(db.all("import_drafts")).toHaveLength(0);
  });

  it("will not undo another workspace's import", async () => {
    await db.createDocument("db", "import_drafts", "d2", { workspace_id: "ws2", created_by: "user2", status: "committed" });
    expect(await call(access, "undo_import", { import_id: "d2" })).toEqual({ error: "Import not found." });
  });

  it("adds up spending without transfers, and an empty month is zero", async () => {
    await transaction("t1", "2026-11-03", "GROCER", "-50.25", "Groceries");
    await transaction("t2", "2026-11-30", "SALARY", "1000.00", "Income - Primary");
    await transaction("t3", "2026-11-05", "TO SAVINGS", "-300.00", "Transfer");
    await transaction("t4", "2026-11-06", "CARD PAYMENT", "-200.00", "Other");
    await transaction("t5", "2026-11-07", "THEIRS", "-999.00", "Groceries", { workspace_id: "ws2" });
    await db.createDocument("db", "transfer_pairs", "p", { workspace_id: "ws1", from_transaction_id: "t4", to_transaction_id: "x" });
    const { months } = await call(access, "get_spending", { from_month: "2026-10", to_month: "2026-11" });
    expect(months).toEqual([
      { month: "2026-10", income: "0.00", spending: "0.00", net: "0.00", by_category: [] },
      { month: "2026-11", income: "1000.00", spending: "-50.25", net: "949.75", by_category: [{ category: "Groceries", amount: "-50.25", transactions: 1 }] },
    ]);
    expect(await call(access, "get_spending", { from_month: "2026-11", to_month: "2026-10" })).toHaveProperty("error");
  });

  it("searches transactions, and totals every match rather than the page", async () => {
    await transaction("t1", "2026-11-03", "GROCER ONE", "-10.00", "Groceries");
    await transaction("t2", "04/11/2026", "GROCER TWO", "-20.00", "Groceries");
    await transaction("t3", "2026-11-05", "BAKERY", "-5.00", "Groceries");
    const found = await call(access, "search_transactions", { from: "2026-11-01", to: "2026-11-30", text: "grocer", limit: 1 });
    expect(found).toMatchObject({ matches: 2, shown: 1, totals_without_transfers: { money_in: "0.00", money_out: "-30.00" } });
    expect(found.transactions).toMatchObject([{ date: "2026-11-04", amount: "-20.00" }]);
  });

  it("hides the details of an unexpected failure", async () => {
    vi.spyOn(db, "listDocuments").mockRejectedValueOnce(new Error("secret internals"));
    expect(await call(access, "whats_missing")).toEqual({ error: "Something went wrong in Tandemly. Try again." });
  });
});
