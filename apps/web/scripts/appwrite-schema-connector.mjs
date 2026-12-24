import { ensureTables } from "./ensure-tables.mjs";

/** Collections for connected AI apps. Safe to run more than once. */
await ensureTables([
  {
    id: "mcp_connections",
    name: "MCP Connections",
    attributes: [
      { key: "workspace_id", size: 64, required: true },
      { key: "user_id", size: 64, required: true },
      { key: "app", size: 40, required: true },
      { key: "last_used_at", size: 30, required: true }
    ],
    indexes: [{ key: "idx_user", attributes: ["user_id"] }]
  },
  {
    // Document IDs are hashes of the tokens. The tokens themselves are never stored.
    id: "mcp_tokens",
    name: "MCP Tokens",
    attributes: [
      { key: "user_id", size: 64, required: true },
      { key: "connection_id", size: 64, required: false },
      { key: "kind", size: 10, required: true },
      { key: "expires_at", size: 30, required: true },
      { key: "used_at", size: 30, required: false },
      { key: "details", size: 1000, required: false }
    ],
    indexes: [{ key: "idx_user_expires", attributes: ["user_id", "expires_at"] }]
  }
]);
