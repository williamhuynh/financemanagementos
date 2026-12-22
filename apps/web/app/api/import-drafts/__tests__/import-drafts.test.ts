// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getApiContext } from "../../../../lib/api-auth";
import { requireWorkspacePermission } from "../../../../lib/workspace-guard";
import { FakeDatabases } from "../../../../lib/__tests__/helpers/fake-databases";
import { commitDraft } from "../../../../lib/imports/commit";
import { getDraft } from "../../../../lib/imports/store";
import type { Review } from "../../../../lib/imports/review";
import { POST as start } from "../route";
import { DELETE as remove, GET as review, PATCH as update } from "../[id]/route";
import { POST as addFile } from "../[id]/files/route";
import { POST as commit } from "../[id]/commit/route";
import { POST as undo } from "../[id]/undo/route";

vi.mock("../../../../lib/api-auth");
vi.mock("../../../../lib/workspace-guard");
vi.mock("../../../../lib/audit");
vi.mock("../../../../lib/rate-limit", async (original) => ({
  ...(await original<typeof import("../../../../lib/rate-limit")>()),
  rateLimit: vi.fn().mockResolvedValue(null),
}));

let db: FakeDatabases;
const context = (workspaceId = "ws1") => ({
  databases: db, config: { databaseId: "db", endpoint: "", projectId: "", apiKey: "" }, workspaceId,
  user: { $id: "user1", email: "", name: "", emailVerification: true, labels: [] },
  role: "owner" as const, plan: "free", featureOverrides: "[]", currency: "AUD",
});
const signIn = (workspaceId?: string) => vi.mocked(getApiContext).mockResolvedValue(context(workspaceId) as never);

beforeEach(() => {
  db = new FakeDatabases();
  signIn();
  vi.mocked(requireWorkspacePermission).mockResolvedValue(undefined as never);
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const URL_BASE = "http://localhost/api/import-drafts";
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (method: string, body: unknown) => new Request(URL_BASE, { method, body: JSON.stringify(body) });

const newDraft = async () => (await (await start(json("POST", {}))).json()).draft.id as string;
const drop = (id: string, name: string, content: string, fields: Record<string, string> = {}) => {
  const form = new FormData();
  form.append("file", new File([content], name));
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return addFile(new Request(URL_BASE, { method: "POST", body: form }), params(id));
};
const look = async (id: string) =>
  (await (await review(new Request(URL_BASE), params(id))).json()) as Review & { accounts: string[] };
const answer = (id: string, body: unknown) => update(json("PATCH", body), params(id));
const save = async (id: string) => commit(json("POST", { approval: (await look(id)).approval }), params(id));
const states = (r: Review) => r.files.map((file) => file.rows.map((row) => row.state));
const saved = () => db.all("transactions");

const JULY = `Date,Description,Debit,Credit,Balance
01 Jul 2024,Coffee,5,,95
01 Jul 2024,Coffee,5,,90
02 Jul 2024,Salary,,100,190
03 Jul 2024,Rent,50,,140`;
const JULY_AUGUST = `${JULY}
01 Aug 2024,Phone,20,,120`;

async function importJuly(name = "BANK_Spend-1111_2024-07.csv", account = "Spend") {
  const id = await newDraft();
  await drop(id, name, JULY);
  const { files } = await look(id);
  await answer(id, { fileId: files[0].id, account });
  expect((await save(id)).status).toBe(200);
  return id;
}

describe("catch-up import", () => {
  it("asks for a new account, then saves every row once", async () => {
    const id = await newDraft();
    expect((await drop(id, "BANK_Spend-1111_2024-07.csv", JULY)).status).toBe(201);
    const before = await look(id);
    expect(before.files[0]).toMatchObject({ questions: ["account"], balanceCheck: "ok" });
    expect((await save(id)).status).toBe(409);
    expect(saved()).toHaveLength(0);

    await answer(id, { fileId: before.files[0].id, account: "Spend", owner: "Alex" });
    await expect((await save(id)).json()).resolves.toEqual({ done: true, saved: 4 });
    expect(saved().map((doc) => doc.amount)).toEqual(["-5.00", "-5.00", "100.00", "-50.00"]);
    expect(saved()[0]).toMatchObject({
      workspace_id: "ws1", date: "2024-07-01", account_name: "Spend", source_owner: "Alex", currency: "AUD", direction: "debit",
    });
    expect(db.all("import_draft_files")).toHaveLength(0);
  });

  it("recognises the account next month and adds only what is new", async () => {
    await importJuly();
    const id = await newDraft();
    await drop(id, "BANK_Spend-1111_2024-08.csv", JULY_AUGUST);
    const next = await look(id);
    expect(next.files[0]).toMatchObject({ account: "Spend", accountSure: true, questions: [] });
    expect(states(next)).toEqual([["duplicate", "duplicate", "duplicate", "duplicate", "new"]]);
    await save(id);
    expect(saved()).toHaveLength(5);
  });

  it("does not assume a second account from the same bank is the first", async () => {
    await importJuly();
    const id = await newDraft();
    await drop(id, "BANK_Savings-2222_2024-07.csv", "Date,Description,Debit,Credit,Balance\n05 Jul 2024,Transfer,,50,550\n06 Jul 2024,Interest,,1,551\n07 Jul 2024,Bonus,,1,552");
    const { files } = await look(id);
    expect(files[0]).toMatchObject({ account: "", questions: ["account"] });
  });

  it("finds the account from overlapping transactions when the file name says nothing", async () => {
    await importJuly();
    const id = await newDraft();
    await drop(id, "transactions.csv", JULY_AUGUST);
    expect((await look(id)).files[0]).toMatchObject({ account: "Spend", accountSure: true });
  });

  it("skips transactions stored with older DD/MM/YYYY dates", async () => {
    const old = [["01/07/2024", "Coffee", "-5.00"], ["01/07/2024", "Coffee", "-5.00"], ["02/07/2024", "Salary", "100.00"], ["03/07/2024", "Rent", "-50.00"], ["03/07/2023", "Rent", "-50.00"]];
    for (const [i, [date, description, amount]] of old.entries()) {
      await db.createDocument("db", "transactions", `old${i}`, {
        workspace_id: "ws1", import_id: "old", date, description, amount, source_account: "Spend", source_owner: "Joint",
      });
    }
    const id = await newDraft();
    await drop(id, "transactions.csv", JULY_AUGUST);
    const result = await look(id);
    expect(result.files[0]).toMatchObject({ account: "Spend", accountSure: true });
    expect(result.saveCount).toBe(1);
  });

  it("counts two overlapping files in one drop once", async () => {
    const id = await newDraft();
    await drop(id, "a.csv", JULY);
    await drop(id, "b.csv", JULY_AUGUST);
    for (const file of (await look(id)).files) await answer(id, { fileId: file.id, account: "Spend" });
    const result = await look(id);
    expect(result.saveCount).toBe(5);
    await save(id);
    expect(saved()).toHaveLength(5);
  });

  it("finishes an interrupted save without repeating or losing rows", async () => {
    const id = await newDraft();
    await drop(id, "a.csv", JULY);
    await answer(id, { fileId: (await look(id)).files[0].id, account: "Spend" });
    const { approval } = await look(id);
    let writes = 0;
    db.beforeCreate = (collection) => {
      // The first of two identical coffees fails while the second is written.
      if (collection === "transactions" && ++writes === 1) throw new Error("connection dropped");
    };
    expect((await commit(json("POST", { approval }), params(id))).status).toBe(500);
    expect(saved().length).toBeLessThan(4);

    db.beforeCreate = null;
    expect((await commit(json("POST", { approval }), params(id))).status).toBe(200);
    expect(saved()).toHaveLength(4);
    await expect((await commit(json("POST", { approval }), params(id))).json()).resolves.toEqual({ done: true });
    expect(saved()).toHaveLength(4);
  });

  it("removes its working copy on retry when cleaning up failed", async () => {
    const id = await newDraft();
    await drop(id, "a.csv", JULY);
    await answer(id, { fileId: (await look(id)).files[0].id, account: "Spend" });
    const { approval } = await look(id);
    const failing = vi.spyOn(db, "deleteDocument").mockRejectedValue(new Error("connection dropped"));
    expect((await commit(json("POST", { approval }), params(id))).status).toBe(500);
    failing.mockRestore();
    expect((await commit(json("POST", { approval }), params(id))).status).toBe(200);
    expect(db.all("import_draft_files")).toHaveLength(0);
    expect(saved()).toHaveLength(4);
  });

  it("pauses at its time limit and carries on", async () => {
    const id = await newDraft();
    await drop(id, "a.csv", JULY);
    await answer(id, { fileId: (await look(id)).files[0].id, account: "Spend" });
    const { approval } = await look(id);
    const ctx = context();
    await expect(commitDraft(ctx, (await getDraft(ctx, id))!, approval, "AUD", 0)).resolves.toMatchObject({ done: false });
    await expect(commitDraft(ctx, (await getDraft(ctx, id))!, approval, "AUD", Infinity)).resolves.toMatchObject({ done: true });
    expect(saved()).toHaveLength(4);
  });

  it("writes each row once when two saves run together", async () => {
    const id = await newDraft();
    await drop(id, "a.csv", JULY);
    await answer(id, { fileId: (await look(id)).files[0].id, account: "Spend" });
    const { approval } = await look(id);
    await Promise.all([1, 2].map(() => commit(json("POST", { approval }), params(id))));
    expect(saved()).toHaveLength(4);
  });

  it("refuses to save something other than what was reviewed", async () => {
    const id = await newDraft();
    await drop(id, "a.csv", JULY);
    await answer(id, { fileId: (await look(id)).files[0].id, account: "Spend" });
    const { approval } = await look(id);
    await db.createDocument("db", "transactions", "elsewhere", {
      workspace_id: "ws1", import_id: "x", date: "2024-07-03", description: "Rent", amount: "-50", source_account: "Spend",
    });
    expect((await commit(json("POST", { approval }), params(id))).status).toBe(409);
    expect(saved()).toHaveLength(1);
  });

  it("undoes only its own import, including transfer pairs", async () => {
    const first = await importJuly();
    const second = await newDraft();
    await drop(second, "BANK_Spend-1111_2024-08.csv", JULY_AUGUST);
    await save(second);
    const august = saved()[4];
    await db.createDocument("db", "transfer_pairs", "pair1", { workspace_id: "ws1", from_transaction_id: "x", to_transaction_id: august.$id });
    await expect((await undo(json("POST", {}), params(second))).json()).resolves.toEqual({ done: true });
    expect(saved()).toHaveLength(4);
    expect(db.all("transfer_pairs")).toHaveLength(0);
    expect((await undo(json("POST", {}), params(first))).status).toBe(200);
    expect(saved()).toHaveLength(0);
    expect(db.all("imports")).toHaveLength(0);
  });

  it("keeps the user's row choices", async () => {
    await importJuly();
    const id = await newDraft();
    await drop(id, "BANK_Spend-1111_2024-08.csv", JULY_AUGUST);
    const file = (await look(id)).files[0];
    await answer(id, { fileId: file.id, rows: [{ index: file.rows[0].index, include: true }, { index: file.rows[4].index, include: false }] });
    const changed = await look(id);
    expect(changed.files[0].rows.map((row) => row.include)).toEqual([true, false, false, false, false]);
  });

  it("asks which way amounts go, and remembers the answer once approved", async () => {
    const card = "Date,Description,Amount\n01/07/2024,Shop,10\n02/07/2024,Cafe,20\n03/07/2024,Payment,-30\n04/07/2024,Fuel,40";
    const id = await newDraft();
    await drop(id, "card-1234.csv", card);
    const file = (await look(id)).files[0];
    expect(file.questions).toEqual(["sign", "account"]);
    await answer(id, { fileId: file.id, positiveMeans: "out", account: "Card" });
    await save(id);
    expect(saved().map((doc) => doc.amount)).toEqual(["-10.00", "-20.00", "30.00", "-40.00"]);

    const next = await newDraft();
    await drop(next, "card-1234 (1).csv", `${card}\n05/08/2024,Gym,15`);
    const again = await look(next);
    expect(again.files[0].questions).toEqual([]);
    expect(again.saveCount).toBe(1);
  });

  it("lets the user choose columns when they cannot be worked out", async () => {
    const id = await newDraft();
    const odd = "01/07/2024,Shop,10,99\n02/07/2024,Cafe,20,5\n03/07/2024,Fuel,30,700";
    await drop(id, "odd.csv", odd);
    const file = (await look(id)).files[0];
    expect(file.questions).toEqual(["columns", "account"]);
    const mapping = { columns: { "Column 1": "date", "Column 2": "description", "Column 3": "amount", "Column 4": "ignore" }, invertAmount: true };
    expect((await drop(id, "odd.csv", odd, { mapping: JSON.stringify(mapping), replace: file.id })).status).toBe(201);
    const fixed = await look(id);
    expect(fixed.files).toHaveLength(1);
    expect(fixed.files[0].rows.map((row) => row.amountCents)).toEqual([-1000, -2000, -3000]);
  });

  it("explains files it cannot use, without affecting the others", async () => {
    const id = await newDraft();
    await drop(id, "a.csv", JULY);
    for (const [name, content] of [["notes.txt", "hi"], ["empty.csv", "a,b\nc,d"], ["bad.xlsx", "not a workbook"]]) {
      expect((await drop(id, name, content)).status).toBe(422);
    }
    expect((await look(id)).files).toHaveLength(1);
  });

  it("refuses a file that mixes accounts", async () => {
    const id = await newDraft();
    const response = await drop(id, "all.csv", "Date,Account Number,Description,Amount\n01/07/2024,111,A,-1\n02/07/2024,222,B,-2");
    expect(response.status).toBe(422);
  });

  it("hides drafts and saved transactions from other workspaces", async () => {
    const id = await importJuly().then(newDraft);
    signIn("ws2");
    expect((await review(new Request(URL_BASE), params(id))).status).toBe(404);
    expect((await undo(json("POST", {}), params(id))).status).toBe(404);
    const other = await newDraft();
    await drop(other, "BANK_Spend-1111_2024-07.csv", JULY);
    expect((await look(other)).files[0]).toMatchObject({ account: "" });
    expect((await look(other)).accounts).toEqual([]);
  });

  it("resumes an unfinished draft and can discard it", async () => {
    const id = await newDraft();
    await drop(id, "a.csv", JULY);
    expect(await newDraft()).toBe(id);
    await remove(new Request(URL_BASE, { method: "DELETE" }), params(id));
    expect(db.all("import_draft_files")).toHaveLength(0);
    expect(await newDraft()).not.toBe(id);
  });
});
