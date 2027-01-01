// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { FakeDatabases } from "../../__tests__/helpers/fake-databases";
import { loadAccounts, loadRecent, type DraftContext } from "../store";

let db: FakeDatabases;
let ctx: DraftContext;
let next = 0;

beforeEach(() => {
  db = new FakeDatabases();
  ctx = { databases: db, config: { databaseId: "db" }, workspaceId: "ws1", user: { $id: "user1" } } as never;
});

const save = (date: string, source_account: string | null, rest: Record<string, unknown> = {}) =>
  db.createDocument("db", "transactions", `t${next++}`, {
    workspace_id: "ws1", date, source_account, account_name: source_account, source_owner: "Joint",
    description: "Shop", amount: "-1.00", ...rest,
  });

describe("loadAccounts", () => {
  it("finds what reading every transaction finds", async () => {
    await save("2026-03-01", "Everyday", { source_owner: "Sam" });
    await save("2026-05-01", "Everyday", { source_owner: "Alex" });
    await save("2026-04-01", "Everyday", { source_owner: "Sam" });
    await save("2026-02-01", "Savings", { source_owner: "" });
    await save("2025-12-31", "Card (1234)");
    // Older rows: no source account, a missing one, or a day-first date.
    await save("2026-01-05", "", { account_name: "Old bank" });
    await save("2026-01-09", null, { account_name: "Old bank" });
    await save("2026-06-01", "", { account_name: "Savings" });
    await save("2026-06-02", "", { account_name: "Unassigned" });
    await save("2026-06-03", "Unassigned");
    await save("31/12/2025", "Everyday");
    await save("30/11/2025", "Closed");
    await save("2026-07-01", "Someone else's", { workspace_id: "ws2" });

    const accounts = await loadAccounts(ctx);
    expect(accounts).toEqual((await loadRecent(ctx)).accounts);
    expect(accounts).toEqual([
      { name: "Card (1234)", owner: "Joint", lastDate: "2025-12-31" },
      { name: "Closed", owner: "Joint", lastDate: "2025-11-30" },
      { name: "Everyday", owner: "Alex", lastDate: "2026-05-01" },
      { name: "Old bank", owner: "Joint", lastDate: "2026-01-09" },
      { name: "Savings", owner: "Joint", lastDate: "2026-06-01" },
    ]);
  });

  it("reads about one row for each account, however many transactions there are", async () => {
    for (let i = 0; i < 300; i++) await save(`2026-01-${String((i % 28) + 1).padStart(2, "0")}`, `Account ${i % 3}`);
    db.reads = 0;
    expect(await loadAccounts(ctx)).toHaveLength(3);
    // Three accounts, and one empty answer each for the end of the list and the two kinds of older row.
    expect(db.reads).toBe(6);
  });

  it("has nothing to list in a new workspace", async () => {
    expect(await loadAccounts(ctx)).toEqual([]);
  });
});
