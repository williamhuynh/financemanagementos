import { beforeEach, describe, expect, it, vi } from "vitest";
import { decide } from "../ai/decide";
import { categorise } from "../imports/categorise";
import { fileNameHint, matchAccount, memoryKey, type MatchInput } from "../imports/match-account";
import { checkStatement } from "../imports/statement";
import type { ParsedRow } from "../imports/types";

vi.mock("../ai/decide", () => ({ decide: vi.fn() }));
const decideMock = vi.mocked(decide);
beforeEach(() => {
  decideMock.mockReset();
  decideMock.mockResolvedValue({ account: null });
});

const row = (description: string, amountCents = -500, index = 0, category = ""): ParsedRow => ({
  index, date: "2024-08-01", description, amountCents, category, categoryConfident: false,
});

describe("fileNameHint", () => {
  it.each([
    ["MYBANK_Everyday-1111_2024-08.xlsx", "mybank everyday 1111"],
    ["MYBANK_Savings-2222_2024-07.xlsx", "mybank savings 2222"],
    ["CBA_Transactions_JulAug24.xlsx", "cba"],
    ["Bankwest_Transactions_03_09_2024.csv", "bankwest"],
    ["Stake_AccountSummaryAUS_010724-310824.xlsx", "stake accountsummaryaus"],
    ["amex march 2025 (2).csv", "amex"],
    ["transactions (3).csv", ""],
    ["Marketplace.csv", "marketplace"],
  ])("reduces %s to '%s'", (name, hint) => expect(fileNameHint(name)).toBe(hint));
});

describe("matchAccount", () => {
  const spend = { name: "Spend", owner: "Joint" };
  const save = { name: "Savings", owner: "Joint" };
  const input = (extra: Partial<MatchInput> = {}): MatchInput => ({
    rows: [row("A"), row("B", -1, 1), row("C", -2, 2)],
    rememberedStrong: [], rememberedWeak: [], stored: [], accounts: [spend, save], fileName: "bank.csv", accountHint: "", ...extra,
  });

  it("trusts a remembered account number", async () => {
    await expect(matchAccount(input({ rememberedStrong: [[], [save]] }))).resolves.toEqual({ account: save, sure: true });
  });

  it("flags a match based only on a general file name", async () => {
    await expect(matchAccount(input({ rememberedWeak: [save] }))).resolves.toEqual({ account: save, sure: false });
  });

  it("asks when a general file name has meant two accounts", async () => {
    await expect(matchAccount(input({ rememberedWeak: [spend, save] }))).resolves.toBeNull();
  });

  it("prefers matching transactions to a general file name", async () => {
    const stored = [{ account: "Savings", rows: input().rows }, { account: "Spend", rows: [row("A")] }];
    await expect(matchAccount(input({ stored, rememberedWeak: [spend] }))).resolves.toEqual({ account: save, sure: true });
  });

  it("hides account numbers from AI and flags its choice", async () => {
    decideMock.mockResolvedValue({ account: "a1" });
    await expect(matchAccount(input({ accountHint: "123 456 7890" }))).resolves.toEqual({ account: save, sure: false });
    expect(JSON.stringify(decideMock.mock.calls[0][0])).not.toMatch(/123|456/);
  });

  it("hashes what it remembers", () => {
    expect(memoryKey("number", "12345678")).not.toContain("1234");
  });
});

describe("categorise", () => {
  const categories = ["Groceries", "Income", "Uncategorised"];

  it("prefers the file, then the latest past choice, then AI", async () => {
    decideMock.mockResolvedValue({ t0: "c1" });
    const rows = await categorise(
      [row("Shop", -1, 0, "groceries"), row("Market"), row("Employer", 500), row("Employer", 500)],
      categories,
      [{ description: "MARKET", amountCents: -9, category: "Groceries" }, { description: "Market", amountCents: -9, category: "Income" }]
    );
    expect(rows.map((r) => r.category)).toEqual(["Groceries", "Groceries", "Income", "Income"]);
    expect(decideMock).toHaveBeenCalledTimes(1);
  });

  it("does not apply a refund's category to a purchase", async () => {
    decideMock.mockResolvedValue({ t0: null });
    const [result] = await categorise([row("Shop", -5)], categories, [{ description: "Shop", amountCents: 5, category: "Income" }]);
    expect(result).toMatchObject({ category: "Uncategorised", categoryConfident: false });
  });

  it("shows AI what the user has put in each category, without numbers", async () => {
    decideMock.mockResolvedValue({});
    const past = [
      { description: "Corner Store 12345678", amountCents: -5, category: "groceries" },
      { description: "Fruit Barn", amountCents: -5, category: "Groceries" },
      { description: "Fruit Barn", amountCents: -7, category: "Groceries" },
      { description: "Employer Pay", amountCents: 900, category: "Income" },
      { description: "Mystery", amountCents: -5, category: "Uncategorised" },
    ];
    await categorise([row("New Shop")], categories, past);
    expect(decideMock.mock.calls[0][0]).toMatchObject({
      past_choices: { Groceries: ["fruit barn", "corner store"], Income: ["employer pay (money in)"] },
    });
    expect(JSON.stringify(decideMock.mock.calls[0])).not.toMatch(/12345678|mystery/i);
  });

  it("keeps requests small however much history there is", async () => {
    decideMock.mockResolvedValue({});
    const many = Array.from({ length: 30 }, (_, i) => `Category ${i}`);
    const words = (i: number) => `${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (i % 25))} `.repeat(30);
    const past = many.flatMap((category) => Array.from({ length: 50 }, (_, i) => ({ description: words(i), amountCents: -5, category })));
    await categorise(Array.from({ length: 60 }, (_, i) => row(`Shop ${i}`)), many, past);
    for (const call of decideMock.mock.calls) expect(JSON.stringify(call).length).toBeLessThan(32_000);
    expect(decideMock.mock.calls.flatMap(([, questions]) => Object.keys(questions))).toHaveLength(60);
  });

  it("splits large files into batches", async () => {
    decideMock.mockResolvedValue({});
    await categorise(Array.from({ length: 100 }, (_, i) => row(`Shop ${i}`)), categories, []);
    expect(decideMock.mock.calls.length).toBeGreaterThan(1);
    const asked = decideMock.mock.calls.flatMap(([, questions]) => Object.keys(questions));
    expect(asked).toHaveLength(100);
  });
});

describe("checkStatement", () => {
  it("reconciles bank accounts and credit cards", () => {
    const rows = [row("Shop", -3000), row("Pay", 1000)];
    expect(checkStatement(10000, 8000, rows, false)).toBe("ok");
    expect(checkStatement(10000, 12000, rows, true)).toBe("ok");
    expect(checkStatement(10000, 12000, rows, false)).toBe("mismatch");
    expect(checkStatement(null, 12000, rows, false)).toBe("unavailable");
  });
});
