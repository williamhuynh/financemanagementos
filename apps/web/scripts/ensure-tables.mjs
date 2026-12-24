import "./load-env.mjs";
import { Client, IndexType, TablesDB } from "node-appwrite";

/** Shared by the setup scripts: creates tables, string columns and indexes that are missing. */

const endpoint = process.env.APPWRITE_ENDPOINT || process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT;
const projectId = process.env.APPWRITE_PROJECT_ID || process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID;
const databaseId = process.env.APPWRITE_DATABASE_ID || process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID;
const apiKey = process.env.APPWRITE_API_KEY;

if (!endpoint || !projectId || !databaseId || !apiKey) {
  console.error("Set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_DATABASE_ID, APPWRITE_API_KEY.");
  process.exit(1);
}

const tables = new TablesDB(new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey));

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

/** Safe to run more than once. */
export async function ensureTables(collections) {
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
  console.log("\nReady.");
}
