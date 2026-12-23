import "./load-env.mjs";
import { Client, IndexType, TablesDB } from "node-appwrite";

const endpoint = process.env.APPWRITE_ENDPOINT || process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT;
const projectId = process.env.APPWRITE_PROJECT_ID || process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID;
const databaseId = process.env.APPWRITE_DATABASE_ID || process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID;
const apiKey = process.env.APPWRITE_API_KEY;

if (!endpoint || !projectId || !databaseId || !apiKey) {
  console.error("Set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_DATABASE_ID, APPWRITE_API_KEY.");
  process.exit(1);
}

const tables = new TablesDB(new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey));

/** Collections for the Claude connector. Safe to run more than once. */
const collections = [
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
];

async function ifMissing(label, create) {
  try {
    await create();
    console.log(`Created ${label}`);
  } catch (error) {
    if (error?.code !== 409) throw error;
    console.log(`Exists  ${label}`);
  }
}

/** Appwrite builds columns in the background; an index needs them finished. */
async function waitForColumns(tableId, keys) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const statuses = await Promise.all(
      keys.map(async (key) => (await tables.getColumn(databaseId, tableId, key)).status)
    );
    if (statuses.every((status) => status === "available")) return;
    if (statuses.includes("failed")) throw new Error(`A column failed to build on ${tableId}.`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out waiting for columns on ${tableId}. Run this script again.`);
}

async function run() {
  for (const { id, name, attributes, indexes } of collections) {
    await ifMissing(id, () => tables.createTable(databaseId, id, name));
    for (const { key, size, required } of attributes) {
      await ifMissing(`${id}.${key}`, () => tables.createStringColumn(databaseId, id, key, size, required));
    }
    await waitForColumns(id, attributes.map(({ key }) => key));
    for (const index of indexes) {
      await ifMissing(`${id} index ${index.key}`, () =>
        tables.createIndex(databaseId, id, index.key, IndexType.Key, index.attributes));
    }
  }
  console.log("\nClaude connector collections are ready.");
}

run().catch((error) => {
  console.error("Setup failed:", error);
  process.exit(1);
});
