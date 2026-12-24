// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDatabases } from "../../../../lib/__tests__/helpers/fake-databases";
import { authenticate } from "../../../../lib/mcp/authenticate";
import { POST as mcp } from "../route";

vi.mock("../../../../lib/mcp/authenticate");
vi.mock("../../../../lib/rate-limit", async (original) => ({
  ...(await original<typeof import("../../../../lib/rate-limit")>()),
  rateLimit: vi.fn().mockResolvedValue(null),
}));

let db: FakeDatabases;
beforeEach(() => {
  db = new FakeDatabases();
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(authenticate).mockImplementation(async () => ({
    databases: db, config: { databaseId: "db" }, workspaceId: "ws1", user: { $id: "user1" }, currency: "AUD", role: "owner",
    plan: "pro", source: { app: "Muse" },
  }) as never);
});

async function call(name: string, args: object = {}) {
  const response = await mcp(new Request("https://money.example/api/mcp", {
    method: "POST",
    headers: { host: "money.example", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  const body = await response.text();
  const { result, error } = JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body);
  if (error || result.isError) return { error: error?.message ?? result.content[0].text };
  return JSON.parse(result.content[0].text);
}

const WITH_BALANCE = `Date,Description,Debit,Credit,Balance
01 Jul 2026,Coffee,5,,95
02 Jul 2026,Salary,,100,195
03 Jul 2026,Rent,50,,145`;
const PLAIN = `Date,Description,Amount
2026-07-01,Coffee,-5.00
2026-07-02,Salary,100.00
2026-07-03,Rent,-50.00`;
const add = (text: string, extra: object = {}) => call("add_file_to_import", { file_name: "july.csv", text, row_count: 3, ...extra });
const files = () => db.all("import_draft_files");

describe("adding a bank export from the chat", () => {
  it("goes through the usual review, saves once approved, and skips what is already saved", async () => {
    const review = await add(WITH_BALANCE);
    expect(review.files).toMatchObject([{
      name: "july.csv", statement_balance_check: "ok",
      to_save: { transactions: 3, money_in: "100.00", money_out: "-55.00" },
      warnings: ["Copied in by Muse, not read from the original file."],
    }]);
    expect(db.all("transactions")).toHaveLength(0);
    const answered = await call("update_import", { fileId: review.files[0].file_id, account: "Everyday", owner: "Joint" });
    expect(await call("save_import", { approval: answered.import.approval })).toMatchObject({ done: true, transactions: 3 });
    expect(db.all("transactions")).toHaveLength(3);

    const again = await add(PLAIN, { net_total: "45" });
    const known = await call("update_import", { fileId: again.files[0].file_id, account: "Everyday" });
    expect(known.files[0]).toMatchObject({ already_saved: 3, to_save: { transactions: 0 } });
  });

  it.each([
    ["the balances printed in the file", { opening_balance: "$100.00", closing_balance: "$145.00" }],
    ["the balances of a card, which show what is owed", { opening_balance: "145", closing_balance: "100" }],
    ["a total", { net_total: "45.00" }],
  ])("accepts a file that agrees with %s", async (_name, figures) => {
    expect(await add(PLAIN, figures)).not.toHaveProperty("error");
    expect(files()).toHaveLength(1);
  });

  it.each([
    ["a skipped row", PLAIN.replace("2026-07-01,Coffee,-5.00\n", ""), { net_total: "45" }],
    ["a changed amount", PLAIN.replace("-50.00", "-60.00"), { net_total: "45" }],
    ["a changed amount, against the printed balances", PLAIN.replace("-50.00", "-60.00"), { opening_balance: "100", closing_balance: "145" }],
    ["a changed amount beside a running balance", WITH_BALANCE.replace("Rent,50", "Rent,60"), {}],
    ["nothing to check it against", PLAIN, {}],
    ["a total that is not a number", PLAIN, { net_total: "about 45" }],
    ["no transactions", "hello there", { net_total: "45" }],
  ])("refuses %s and leaves nothing behind", async (_name, text, figures) => {
    expect(await add(text, figures)).toHaveProperty("error");
    expect(files()).toHaveLength(0);
    expect(db.all("import_drafts")).toHaveLength(0);
  });

  it("does not hand over the figure that would make a wrong copy pass", async () => {
    const { error } = await add(PLAIN.replace("-50.00", "-60.00"), { net_total: "45" });
    expect(error).not.toMatch(/35/);
    expect((await add(WITH_BALANCE.replace("Rent,50", "Rent,60"))).error).toContain("Balance column");
    expect((await add(PLAIN, { row_count: 4, net_total: "45" })).error).not.toMatch(/\b3\b/);
  });

  it("puts files sent at the same moment in one import, and a repeated one in once", async () => {
    const august = PLAIN.replaceAll("2026-07", "2026-08");
    await Promise.all([add(PLAIN, { net_total: "45" }), add(august, { net_total: "45", file_name: "august.csv" })]);
    await add(PLAIN, { net_total: "45" });
    expect(db.all("import_drafts")).toHaveLength(1);
    expect((await call("review_import")).files.map((file: { name: string }) => file.name).sort()).toEqual(["august.csv", "july.csv"]);
  });
});
