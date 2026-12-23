import { readPdfText, readStatement } from "../imports/statement";
import { centsToAmount } from "../imports/values";
import type { TransactionExtractor, ExtractionResult } from "./types";

export class PdfExtractor implements TransactionExtractor {
  readonly source = "PDF";
  readonly accepts = [".pdf", "application/pdf"];

  async extract(input: Buffer): Promise<ExtractionResult> {
    const text = await readPdfText(input);
    if (!text.trim()) {
      return { rows: [], source: this.source, warnings: ["PDF contained no extractable text."] };
    }

    const { rows, balanceCheck } = await readStatement(text);
    const readable = rows.filter((row) => !row.invalid);
    const warnings: string[] = [];
    if (readable.length === 0) warnings.push("No transactions could be extracted from the PDF.");
    if (readable.length < rows.length) warnings.push(`${rows.length - readable.length} rows could not be read.`);
    if (balanceCheck === "mismatch") {
      warnings.push("These transactions do not add up to the statement's closing balance. Check for missing rows.");
    }
    return {
      rows: readable.map((row) => ({
        date: row.date,
        description: row.description,
        amount: centsToAmount(row.amountCents),
      })),
      source: this.source,
      warnings,
    };
  }
}
