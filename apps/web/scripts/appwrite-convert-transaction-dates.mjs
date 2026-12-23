import "./load-env.mjs";
import fs from "node:fs";
import { Client, Query, TablesDB } from "node-appwrite";

/**
 * Convert transaction dates stored as DD/MM/YYYY to YYYY-MM-DD.
 *
 *   node scripts/appwrite-convert-transaction-dates.mjs                       preview only
 *   node scripts/appwrite-convert-transaction-dates.mjs --apply backup.json   save old dates, then convert
 *   node scripts/appwrite-convert-transaction-dates.mjs --restore backup.json put the old dates back
 *
 * Changes the `date` field only. Safe to run again if it is interrupted.
 * The key needs rows.read, and rows.write to apply or restore.
 */
const endpoint = process.env.APPWRITE_ENDPOINT || process.env.NEXT_PUBLIC_APPWRITE_ENDPOINT;
const projectId = process.env.APPWRITE_PROJECT_ID || process.env.NEXT_PUBLIC_APPWRITE_PROJECT_ID;
const databaseId = process.env.APPWRITE_DATABASE_ID || process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID;
const apiKey = process.env.APPWRITE_API_KEY;
const [mode, file] = process.argv.slice(2);

if (!endpoint || !projectId || !databaseId || !apiKey) {
  console.error("Missing Appwrite env vars.");
  process.exit(1);
}
if (mode && (!["--apply", "--restore"].includes(mode) || !file)) {
  console.error("Use --apply <new backup file> or --restore <backup file>.");
  process.exit(1);
}

const tables = new TablesDB(new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey));
const TABLE = "transactions";

async function listOldDates() {
  const rows = [];
  while (true) {
    const page = await tables.listRows(databaseId, TABLE, [
      Query.contains("date", ["/"]),
      Query.limit(500),
      ...(rows.length ? [Query.cursorAfter(rows.at(-1).$id)] : [])
    ]);
    rows.push(...page.rows);
    if (page.rows.length < 500) return rows.map(({ $id, date }) => ({ id: $id, date }));
  }
}

/** Day first, as Australian banks write it. Null if it is not a real date. */
function toIso(value) {
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().startsWith(iso) ? iso : null;
}

async function writeDates(changes) {
  for (let start = 0; start < changes.length; start += 10) {
    await Promise.all(changes.slice(start, start + 10).map(({ id, date }) =>
      tables.updateRow(databaseId, TABLE, id, { date })));
  }
}

if (mode === "--restore") {
  const backup = JSON.parse(fs.readFileSync(file, "utf8"));
  await writeDates(backup);
  console.log(`Restored ${backup.length} dates.`);
} else {
  const old = await listOldDates();
  const changes = old.map(({ id, date }) => ({ id, from: date, date: toIso(date) }));
  const unclear = changes.filter(({ date }) => !date);
  console.log(`${old.length} old dates found, ${unclear.length} not recognised.`);
  if (unclear.length) {
    console.error("Nothing changed. Check these first:", unclear);
    process.exit(1);
  }
  if (mode === "--apply" && old.length) {
    fs.writeFileSync(file, JSON.stringify(old, null, 1), { flag: "wx" });
    await writeDates(changes);
    console.log(`Converted ${changes.length}. Old dates left: ${(await listOldDates()).length}. Backup: ${file}`);
  }
}
