import { ensureTables } from "./ensure-tables.mjs";

/** The activity history: who changed what, and when. Safe to run more than once. */
await ensureTables([
  {
    id: "audit_logs",
    name: "Audit Logs",
    attributes: [
      { key: "workspace_id", size: 64, required: true },
      { key: "user_id", size: 64, required: true },
      { key: "action", size: 32, required: true },
      { key: "resource_type", size: 40, required: true },
      { key: "resource_id", size: 64, required: false },
      { key: "summary", size: 500, required: true },
      { key: "metadata", size: 5000, required: false },
      { key: "ip_address", size: 64, required: false },
      { key: "created_at", size: 30, required: true }
    ],
    indexes: [{ key: "idx_workspace_created", attributes: ["workspace_id", "created_at"] }]
  }
]);
