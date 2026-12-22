import { describe, it, expect } from "vitest";
import { centsToAmount, parseCents, parseIsoDate } from "../imports/values";

describe("parseCents", () => {
  it.each([
    ["1,234.56", 123456], ["-$12.30", -1230], ["$-12.30", -1230], ["(12.30)", -1230],
    ["12.30 DR", -1230], ["12.30 CR", 1230], ["12.30-", -1230], ["0.1", 10], [".5", 50],
    ["AUD 20", 2000], ["A$20.00", 2000], ["\u221220", -2000], ["+7", 700], ["0", 0], ["-0.00", 0],
    ["", null], ["abc", null], ["1.2.3", null], ["AB123", null], ["123-456", null],
  ])("reads %s as %s", (input, expected) => {
    expect(parseCents(input)).toBe(expected);
  });

  it("formats cents back to an amount", () => {
    expect(centsToAmount(-1205)).toBe("-12.05");
  });
});

describe("parseIsoDate", () => {
  it.each([
    ["2024-08-07", "2024-08-07"], ["07/08/2024", "2024-08-07"], ["7/8/24", "2024-08-07"],
    ["14 Aug 2024", "2024-08-14"], ["14-Aug-24", "2024-08-14"], ["Wed, 14 August 2024", "2024-08-14"],
    ["09-03-2025 02:03:04", "2025-03-09"], ["2025-03-09T02:03:04Z", "2025-03-09"], ["20240807", "2024-08-07"],
    ["31/02/2024", null], ["08/31/2024", null], ["14 Foo 2024", null], ["12.50", null], ["", null], ["Transfer 14 Aug", null],
  ])("reads %s as %s", (input, expected) => {
    expect(parseIsoDate(input)).toBe(expected);
  });
});
