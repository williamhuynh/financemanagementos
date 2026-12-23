// @vitest-environment node
import { describe, expect, it } from "vitest";
import { findByApp } from "../screenshot";

const assets = ["Charles Schwab US", "Stake US", "Stake AU", "Home Loan", "Banksia Super"].map((name) => ({ name }));

describe("findByApp", () => {
  it.each([
    ["Schwab", "Charles Schwab US"], ["charles schwab", "Charles Schwab US"], ["Banksia", "Banksia Super"],
  ])("matches %s to %s", (app, name) => {
    expect(findByApp(app, assets)?.name).toBe(name);
  });

  it.each(["Stake", "Home Loans", "Super", "Vanguard", ""])("does not guess for %j", (app) => {
    expect(findByApp(app, assets)).toBeNull();
  });
});
