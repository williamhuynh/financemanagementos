// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDashboardMonth, getExpenseBreakdown } from "../data";
import { FakeDatabases } from "./helpers/fake-databases";

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("node-appwrite", async (original) => ({
  ...(await original<typeof import("node-appwrite")>()),
  Databases: function Databases() { return fake.db; },
}));

let db: FakeDatabases;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-12-10T02:00:00.000Z"), toFake: ["Date"] });
  for (const name of ["ENDPOINT", "PROJECT_ID", "DATABASE_ID", "API_KEY"]) vi.stubEnv(`APPWRITE_${name}`, "https://a.example/v1");
  fake.db = db = new FakeDatabases();
  const rows = [
    ["nov-pay", "2026-11-15", "900.00", "Income"], ["nov-food", "2026-11-20", "-100.00", "Groceries"],
    ["dec-pay", "2026-12-01", "1000.00", "Income"], ["dec-food", "2026-12-02", "-250.00", "Groceries"],
    ["dec-out", "2026-12-03", "-500.00", "Groceries"], ["dec-in", "2026-12-03", "500.00", "Income"],
    ["oct-food", "2026-10-31", "-70.00", "Groceries"],
  ];
  for (const [id, date, amount, category_name] of rows) {
    await db.createDocument("db", "transactions", id, {
      workspace_id: "ws1", date, amount, category_name, direction: amount.startsWith("-") ? "debit" : "credit",
      description: id, account_name: "Everyday", currency: "AUD",
    });
  }
  await db.createDocument("db", "transfer_pairs", "pair", {
    workspace_id: "ws1", from_transaction_id: "dec-out", to_transaction_id: "dec-in",
  });
  db.reads = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it("works out spending and cash flow from one read of each transaction", async () => {
  const { breakdown, cashFlow } = await getDashboardMonth("ws1", "AUD", "2026-12");
  // Four rows in December, two in November, and one transfer pair.
  expect(db.reads).toBe(7);
  expect(breakdown.totalAmount).toBe(250);
  expect(cashFlow).toMatchObject({ incomeTotal: 1000, expenseTotal: -250, netTotal: 750, previousMonthNetTotal: 800 });
});

it("shows the same spending as the reports page, for this month, another, or one out of range", async () => {
  for (const month of [undefined, "2026-11", "2024-01"]) {
    const { breakdown, cashFlow } = await getDashboardMonth("ws1", "AUD", month);
    expect(breakdown).toEqual(await getExpenseBreakdown("ws1", "AUD", month));
    expect(cashFlow.selectedMonth).toBe(breakdown.selectedMonth);
    expect(cashFlow.monthOptions).toEqual(breakdown.monthOptions);
  }
});

it("shows an empty month when the database refuses", async () => {
  vi.spyOn(db, "listDocuments").mockRejectedValue(new Error("limit reached"));
  const { breakdown, cashFlow } = await getDashboardMonth("ws1", "AUD", "2026-12");
  expect(breakdown.categories).toEqual([]);
  expect(cashFlow.steps).toEqual([]);
});
