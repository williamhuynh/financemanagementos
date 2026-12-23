// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { askStructured } from "../../ai/extract";
import { splitStatement } from "../split-statement";
import { readStatement, StatementTooSlowError } from "../statement";

vi.mock("../../ai/extract", () => ({ askStructured: vi.fn() }));

const HEADING = "Example Bank\nPeriod 1 Jan 2026 to 31 Dec 2026\nDate Description Amount Balance";
const row = (i: number) => `${(i % 28) + 1} Mar SHOP ${i} 1.00 ${1000 - i}.00`;
const statement = (count: number, line = row) =>
  [HEADING, ...Array.from({ length: count }, (_, i) => line(i))].join("\n");

/** Stands in for the AI: copies the SHOP lines out of the part it was given. */
const copyRows = (user: string) => ({
  accountName: "Everyday", accountNumber: null, isCreditCard: false,
  openingBalance: user.includes("HEADING") ? null : "1000.00",
  closingBalance: user.includes("SHOP 299 ") ? "700.00" : null,
  transactions: [...user.slice(user.indexOf("PART")).matchAll(/SHOP (\d+)/g)]
    .map(([description]) => ({ date: "2026-03-01", description, amount: "-1.00" })),
});
const ask = vi.mocked(askStructured);
beforeEach(() => {
  ask.mockReset();
  ask.mockImplementation(async (_schema, _name, prompt) => copyRows(prompt.user) as never);
});

describe("splitStatement", () => {
  it("keeps every line once and in order, cutting only before a dated line", () => {
    const { heading, parts } = splitStatement(statement(300));
    expect(heading).toBe(HEADING);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.join("\n")).toBe(statement(300));
    for (const part of parts.slice(1)) expect(part).toMatch(/^\d+ Mar SHOP/);
  });

  it("does not cut inside a transaction that wraps over lines", () => {
    const wrapped = (i: number) => `02/03/2026 SHOP ${i}\nCard xx1234 Value Date\n01/03/2026 1.00 ${1000 - i}.00`;
    const { parts } = splitStatement(statement(100, wrapped));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts.slice(1)) expect(part).toMatch(/^02\/03\/2026 SHOP/);
  });

  it("keeps the statement whole when it is short, has no dated lines, or the year is unknown", () => {
    for (const text of [statement(40), statement(300, (i) => `SHOP ${i} 1.00`), statement(300).replaceAll("2026", "")]) {
      expect(splitStatement(text)).toEqual({ heading: "", parts: [text] });
    }
  });
});

describe("readStatement", () => {
  it("joins the parts of a long statement in order and checks the balance across them", async () => {
    const { rows, balanceCheck, accountHint } = await readStatement(statement(300));
    expect(rows.map((item) => item.description)).toEqual(Array.from({ length: 300 }, (_, i) => `SHOP ${i}`));
    expect(rows.map((item) => item.index)).toEqual(rows.map((_, i) => i));
    expect(balanceCheck).toBe("ok");
    expect(accountHint).toBe("Everyday");
  });

  it("asks once more for a part that fails", async () => {
    ask.mockRejectedValueOnce(new Error("bad reply"));
    expect((await readStatement(statement(300))).rows).toHaveLength(300);
  });

  it("fails rather than returning a statement with a part missing", async () => {
    ask.mockImplementation(async (_schema, _name, prompt) => {
      if (prompt.user.includes("SHOP 150 ")) throw new Error("bad reply");
      return copyRows(prompt.user) as never;
    });
    await expect(readStatement(statement(300))).rejects.toThrow("bad reply");
  });

  it("says when it ran out of time", async () => {
    ask.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    await expect(readStatement(statement(5))).rejects.toBeInstanceOf(StatementTooSlowError);
    await expect(readStatement(statement(300))).rejects.toBeInstanceOf(StatementTooSlowError);
  });
});
