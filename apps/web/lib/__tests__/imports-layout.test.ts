import { describe, it, expect } from "vitest";
import { buildRows, checkRunningBalance, inferMapping, layoutFingerprint } from "../imports/layout";
import { findBestTable, readCsv } from "../imports/table";

/** Invented data, in the layouts real bank exports use. */
const TITLED_POSITIVE_DEBITS = `Everyday-1111_2025-03,,,,
Date,Description,Debit,Credit,Balance
10 Mar 2025,Payment from A Person,,400,480.00
10 Mar 2025,Payment to B Person,400,,80.00
12 Mar 2025,App store,1.50,,78.50
15 Mar 2025,Refund,,20,98.50`;

const NEGATIVE_DEBITS = `BSB Number,Account Number,Transaction Date,Narration,Cheque Number,Debit,Credit,Balance,Transaction Type
000-000,123456,18/03/2025,GROCER,,-30,,120.00,WDC
000-000,123456,13/03/2025,ADS,,-210.10,,150.00,WDC
000-000,123456,11/03/2025,Transfer,,,340,360.10,DEP
000-000,123456,04/03/2025,Lunch,,-9,,20.10,WDL`;

const HEADERLESS = `28/03/2025,+145.00,"Transfer From A Person",230.50
26/03/2025,-12.00,"Transfer To B Person",85.50
26/03/2025,97.50,"Salary",97.50
20/03/2025,-145.00,"Card purchase",0.00`;

const load = (csv: string) => {
  const table = findBestTable(readCsv(csv))!;
  const mapping = inferMapping(table)!;
  return { table, mapping, rows: buildRows(table, mapping) };
};

describe("bank layouts", () => {
  it("skips a title row and reads debits written as positives", () => {
    const { rows } = load(TITLED_POSITIVE_DEBITS);
    expect(rows.map((r) => r.amountCents)).toEqual([40000, -40000, -150, 2000]);
    expect(rows[0].date).toBe("2025-03-10");
    expect(checkRunningBalance(rows)).toBe("ok");
  });

  it("reads debits written as negatives", () => {
    const { rows, mapping } = load(NEGATIVE_DEBITS);
    expect(rows.map((r) => r.amountCents)).toEqual([-3000, -21010, 34000, -900]);
    expect(mapping.columns["Account Number"]).toBe("account");
    expect(checkRunningBalance(rows)).toBe("ok");
  });

  it("tells amount from balance when there are no headers", () => {
    const { rows, mapping } = load(HEADERLESS);
    expect(Object.values(mapping.columns)).toEqual(["date", "amount", "description", "balance"]);
    expect(rows.map((r) => r.amountCents)).toEqual([14500, -1200, 9750, -14500]);
  });

  it("uses the balance to correct reversed signs", () => {
    const { mapping, rows } = load(`Date,Description,Amount,Balance
01/03/2025,Shop,10,90
02/03/2025,Shop,20,70
03/03/2025,Refund,-5,75
04/03/2025,Shop,15,60`);
    expect(mapping.invertAmount).toBe(true);
    expect(rows.map((r) => r.amountCents)).toEqual([-1000, -2000, 500, -1500]);
  });

  it("ignores a zero in the unused debit or credit column", () => {
    const { rows } = load("Date,Description,Debit,Credit\n01/03/2025,Shop,10.00,0.00\n02/03/2025,Pay,0.00,50.00");
    expect(rows.map((r) => r.amountCents)).toEqual([-1000, 5000]);
  });

  it("keeps unreadable rows and marks them", () => {
    const { rows } = load("Date,Description,Amount\n01/03/2025,Shop,-10\n02/03/2025,Odd,ten\nsoon,Later,-5");
    expect(rows.map((r) => r.invalid)).toEqual([undefined, "Amount not recognised", "Date not recognised"]);
  });

  it("does not guess between number columns that do not reconcile", () => {
    const table = findBestTable(readCsv("01/03/2025,Shop,10,99\n02/03/2025,Cafe,20,5\n03/03/2025,Fuel,30,700\n04/03/2025,Gym,40,1"))!;
    expect(inferMapping(table)).toBeNull();
  });

  it("strips a byte order mark", () => {
    expect(load(`\uFEFFDate,Description,Amount\n01/03/2025,Shop,-10`).rows).toHaveLength(1);
  });

  it("finds nothing in a file without transactions", () => {
    expect(findBestTable(readCsv("hello,world\nfoo,bar"))).toBeNull();
  });
});

describe("findBestTable", () => {
  it("prefers cash transactions to trades in a broker workbook", () => {
    const table = findBestTable([
      { name: "Trades", cells: [["SYMBOL", "DATE", "UNITS", "NET AMOUNT"], ["ABC", "05-03-2025", "2", "100"]] },
      { name: "Cash Transactions", cells: [["DATE", "TRANSACTION TYPE", "AMOUNT", "REFERENCE"], ["09-03-2025 02:03:04", "DIVIDEND", "9.5", "ABC Dividend"]] },
    ])!;
    expect(table.sheet).toBe("Cash Transactions");
    expect(table.ignoredSheets).toEqual(["Trades"]);
  });
});

describe("layoutFingerprint", () => {
  it("matches the same layout and separates different headerless ones", () => {
    const print = (csv: string) => layoutFingerprint(findBestTable(readCsv(csv))!);
    expect(print(HEADERLESS)).toBe(print("01/01/2025,-5.00,Other,20.00\n02/01/2025,-5.00,Other,15.00"));
    expect(print(HEADERLESS)).not.toBe(print("01/01/2025,Other,-5.00,20.00"));
    expect(print(TITLED_POSITIVE_DEBITS)).not.toBe(print(NEGATIVE_DEBITS));
  });
});

describe("checkRunningBalance", () => {
  const rows = (balances: number[]) => balances.map((balanceCents, index) => ({
    index, date: "2026-03-01", description: "Shop", amountCents: -100, balanceCents, category: "", categoryConfident: false,
  }));

  it("ignores a balance column that never changes", () => {
    expect(checkRunningBalance(rows([0, 0, 0, 0]))).toBe("unavailable");
  });

  it("reports balances that do not follow from the amounts", () => {
    expect(checkRunningBalance(rows([1000, 950, 700, 20]))).toBe("mismatch");
  });
});
