import "./load-env.mjs";
import { Client, IndexType, TablesDB } from "node-appwrite";

const endpoint = process.env.APPWRITE_ENDPOINT || process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT;
const projectId =
  process.env.APPWRITE_PROJECT_ID || process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID;
const databaseId =
  process.env.APPWRITE_DATABASE_ID || process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID;
const apiKey = process.env.APPWRITE_API_KEY;

if (!endpoint || !projectId || !databaseId || !apiKey) {
  console.error("Missing Appwrite env vars.");
  console.error(
    "Set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_DATABASE_ID, APPWRITE_API_KEY."
  );
  process.exit(1);
}

const client = new Client();
client.setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
const tables = new TablesDB(client);

/**
 * Collections for the catch-up import. Safe to run more than once: existing
 * collections, attributes and indexes are left as they are.
 *
 * Uses Appwrite's newer "tables" API, so the key needs write access to tables,
 * columns and indexes, and read access to columns.
 */
const collections = [
  {
    id: "import_drafts",
    name: "Import Drafts",
    attributes: [
      { key: "workspace_id", size: 64, required: true },
      { key: "created_by", size: 64, required: true },
      { key: "status", size: 20, required: true }
    ],
    indexes: [{ key: "idx_workspace_user_status", attributes: ["workspace_id", "created_by", "status"] }]
  },
  {
    id: "import_draft_files",
    name: "Import Draft Files",
    attributes: [
      { key: "workspace_id", size: 64, required: true },
      { key: "draft_id", size: 64, required: true },
      { key: "file_name", size: 160, required: true },
      { key: "file_type", size: 10, required: true },
      { key: "account", size: 120, required: false },
      { key: "owner", size: 40, required: false },
      { key: "details", size: 200000, required: true },
      { key: "rows", size: 4000000, required: true }
    ],
    indexes: [{ key: "idx_workspace_draft", attributes: ["workspace_id", "draft_id"] }]
  },
  {
    id: "import_memory",
    name: "Import Memory",
    attributes: [
      { key: "workspace_id", size: 64, required: true },
      { key: "value", size: 50000, required: true }
    ],
    indexes: [{ key: "idx_workspace_id", attributes: ["workspace_id"] }]
  },
  {
    // Existing collection: adds one optional field, so a whole import can be undone.
    id: "imports",
    existing: true,
    attributes: [{ key: "draft_id", size: 64, required: false }],
    indexes: [{ key: "idx_workspace_draft", attributes: ["workspace_id", "draft_id"] }]
  },
  {
    // Existing collection: the same optional field, for balances read from screenshots.
    id: "asset_values",
    existing: true,
    attributes: [{ key: "draft_id", size: 64, required: false }],
    indexes: [{ key: "idx_workspace_draft", attributes: ["workspace_id", "draft_id"] }]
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

/** Appwrite builds attributes in the background; an index needs them finished. */
async function waitForAttributes(collectionId, keys) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const statuses = await Promise.all(
      keys.map(async (key) => (await tables.getColumn(databaseId, collectionId, key)).status)
    );
    if (statuses.every((status) => status === "available")) return;
    if (statuses.includes("failed")) throw new Error(`An attribute failed to build on ${collectionId}.`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out waiting for attributes on ${collectionId}. Run this script again.`);
}

async function run() {
  for (const { id, name, existing, attributes, indexes } of collections) {
    if (!existing) await ifMissing(id, () => tables.createTable(databaseId, id, name));
    for (const { key, size, required } of attributes) {
      await ifMissing(`${id}.${key}`, () =>
        tables.createStringColumn(databaseId, id, key, size, required));
    }
    await waitForAttributes(id, attributes.map(({ key }) => key));
    for (const index of indexes) {
      await ifMissing(`${id} index ${index.key}`, () =>
        tables.createIndex(databaseId, id, index.key, IndexType.Key, index.attributes));
    }
  }
  console.log("\nCatch-up import collections are ready.");
}

run().catch((error) => {
  console.error("Setup failed:", error);
  process.exit(1);
});
