// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "../../middleware";

vi.mock("../session", () => ({ sessionOptions: { password: "x".repeat(40), cookieName: "test" } }));

const visit = (path: string, method = "GET") => middleware(new NextRequest(`https://money.example${path}`, { method }));

describe("middleware without a session", () => {
  it("lets the connector check its own tokens", async () => {
    for (const path of ["/api/mcp", "/api/oauth/token", "/api/oauth/register"]) {
      expect((await visit(path, "POST")).status, path).toBe(200);
    }
    for (const path of ["/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-authorization-server"]) {
      expect((await visit(path)).status, path).toBe(200);
    }
  });

  it("still protects approval, the list of connections and everything else", async () => {
    for (const path of ["/api/oauth/approve", "/api/mcp/connections", "/api/mcp/", "/api/oauth/token/x", "/api/assets"]) {
      expect((await visit(path, "POST")).status, path).toBe(401);
    }
  });

  it("keeps the whole address when it sends someone to sign in", async () => {
    const location = new URL((await visit("/oauth/authorize?state=a%26b&x=1")).headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/oauth/authorize?state=a%26b&x=1");
  });
});
