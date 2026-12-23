// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { createDatabasesClient, createSessionClient, getApiContext, getServerConfig } from "../../../../lib/api-auth";
import { FakeDatabases } from "../../../../lib/__tests__/helpers/fake-databases";
import { DELETE } from "../route";
import { GET } from "../export/route";

vi.mock("../../../../lib/api-auth");
vi.mock("../../../../lib/audit");
vi.mock("../../../../lib/session", () => ({ getSession: vi.fn().mockResolvedValue({ destroy: vi.fn() }) }));
vi.mock("../../../../lib/rate-limit", async (original) => ({
  ...(await original<typeof import("../../../../lib/rate-limit")>()),
  rateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("node-appwrite", async (original) => ({
  ...(await original<typeof import("node-appwrite")>()),
  Users: class { delete = vi.fn(); },
}));

let db: FakeDatabases;
beforeEach(async () => {
  db = new FakeDatabases();
  const config = { databaseId: "db", endpoint: "http://localhost/v1", projectId: "p", apiKey: "k" };
  const user = { $id: "u1", email: "a@example.com", name: "A" };
  vi.mocked(getServerConfig).mockReturnValue(config);
  vi.mocked(createDatabasesClient).mockReturnValue(db as never);
  vi.mocked(createSessionClient).mockResolvedValue({ account: { get: async () => user } } as never);
  vi.mocked(getApiContext).mockResolvedValue({ config, user, databases: db, workspaceId: "ws1", role: "owner" } as never);
  await db.createDocument("db", "workspaces", "ws1", { name: "Home", owner_id: "u1" });
  await db.createDocument("db", "workspace_members", "m1", { workspace_id: "ws1", user_id: "u1", role: "owner" });
  await db.createDocument("db", "assets", "a1", { workspace_id: "ws1", name: "Savings" });
  for (let i = 0; i < 120; i++) {
    await db.createDocument("db", "asset_values", `v${i}`, { workspace_id: "ws1", asset_id: i ? "a1" : "", value: i });
  }
  await db.createDocument("db", "asset_values", "other", { workspace_id: "ws2", asset_id: "a9", value: 1 });
});

it("exports every asset value in the workspace, and no one else's", async () => {
  const response = await GET(new Request("http://localhost/api/account/export"));
  expect(response.status).toBe(200);
  const [workspace] = (await response.json()).workspaces;
  expect(workspace.assetValuations).toHaveLength(120);
});

it("deletes asset values with the account, and leaves other workspaces alone", async () => {
  const response = await DELETE(new Request("http://localhost/api/account", { method: "DELETE", body: "{}" }));
  expect(response.status).toBe(200);
  expect(db.all("assets")).toHaveLength(0);
  expect(db.all("asset_values").map((doc) => doc.$id)).toEqual(["other"]);
});
