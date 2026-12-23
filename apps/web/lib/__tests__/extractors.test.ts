import { describe, it, expect } from "vitest";
import { resolveExtractor } from "../extractors/index";

describe("resolveExtractor", () => {
  it("returns a PdfExtractor for '.pdf'", () => {
    const extractor = resolveExtractor(".pdf");
    expect(extractor).not.toBeNull();
    expect(extractor!.source).toBe("PDF");
  });

  it("returns a PdfExtractor for 'application/pdf'", () => {
    const extractor = resolveExtractor("application/pdf");
    expect(extractor).not.toBeNull();
    expect(extractor!.source).toBe("PDF");
  });

  it("is case-insensitive", () => {
    expect(resolveExtractor(".PDF")).not.toBeNull();
    expect(resolveExtractor("APPLICATION/PDF")).not.toBeNull();
  });

  it("returns null for unsupported file types", () => {
    expect(resolveExtractor(".csv")).toBeNull();
    expect(resolveExtractor(".xlsx")).toBeNull();
    expect(resolveExtractor("text/plain")).toBeNull();
  });
});
