# Catch-up Import (Phase 1) Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Drop many CSV and PDF exports at once, review one screen, approve once, with overlapping exports always safe.

**Architecture:** Pure functions in `lib/imports/` do parsing, matching and duplicate counting. Two AI clients in `lib/ai/` only interpret and choose. Thin API routes persist a draft in Appwrite, and a new client screen reviews it. Screenshots/balances (phase 2) and MCP (phase 3) get their own plans.

**Tech Stack:** Next.js 16, TypeScript, Appwrite, Zod 4, Papa Parse, pdf-parse, Vitest, OpenRouter.

**Design:** `docs/plans/2026-12-22-catch-up-import-design.md`

**Status:** Built. File names and details changed along the way; the design document and code are current.

**Conventions:** Run commands from `apps/web/` (install with `npm ci` at the repo root). Follow `CLAUDE.md`: `getApiContext`, `requireWorkspacePermission`, `COLLECTIONS.*`, `apiFetch`, `{ error }` responses, ISO dates in storage, "Transactions" in UI text. Each task is TDD: write the test, see it fail, implement, see it pass, commit.

---

### Task 1: Shared types and money helper

**Files:** Create `lib/imports/types.ts`, `lib/imports/money.ts`; test `lib/__tests__/imports-money.test.ts`

```ts
// types.ts
export type DraftRow = {
  index: number;            // position in file; part of the stable transaction ID
  date: string;             // ISO
  description: string;      // max 200 chars, matching the Appwrite column
  amountCents: number;      // negative = money out
  currency?: string;
  category: string;
  categoryConfident: boolean;
  state: "new" | "duplicate" | "possible_duplicate" | "invalid";
  include: boolean;
};
export type ColumnMapping = {
  columns: Record<string, "ignore" | "date" | "description" | "amount" | "debit" |
    "credit" | "account" | "category" | "currency" | "balance">;
  invertAmount: boolean;
};
export type DraftQuestion = { id: string; kind: "account" | "mapping"; prompt: string; options: string[] };
```

Tests for `parseCents(value: string): number | null`:

| Input | Output |
|---|---|
| `"1,234.56"` | `123456` |
| `"-$12.30"` | `-1230` |
| `"(12.30)"` | `-1230` |
| `"12.30 DR"` / `"12.30 CR"` | `-1230` / `1230` |
| `"0.1"` | `10` |
| `""`, `"abc"`, `"1.2.3"` | `null` |

```ts
export function parseCents(value: string): number | null {
  const text = value.trim().toUpperCase();
  if (!text) return null;
  const negative = /^\(.*\)$/.test(text) || text.includes("-") || /\bDR$/.test(text);
  const digits = text.replace(/[^0-9.]/g, "");
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(digits)) return null;
  const cents = Math.round(Number(digits) * 100);
  return negative && cents !== 0 ? -cents : cents;
}

export function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}
```

Commit: `feat: add import draft types and money parsing`

### Task 2: Duplicate detection

**Files:** Create `lib/imports/duplicates.ts`; test `lib/__tests__/imports-duplicates.test.ts`

Write tests for each of these cases:

1. A row already stored is `duplicate`.
2. Two identical rows, one stored: one `duplicate`, one `new`.
3. Two identical rows, none stored: both `new`.
4. Files A and B overlap, each with the same two identical rows: two `new` in total, not four.
5. A has one copy and B has two: two `new` in total.
6. Same date and amount, different description: `possible_duplicate`.
7. Same row in a different account: `new`.
8. Case, punctuation and spacing differences in the description still match.

```ts
import type { DraftRow } from "./types";

type Comparable = Pick<DraftRow, "date" | "description" | "amountCents">;
export type AccountRows<T extends Comparable> = { account: string; rows: T[] };

const text = (value: string) =>
  value.slice(0, 200).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const looseKey = (account: string, row: Comparable) =>
  JSON.stringify([text(account), row.date, row.amountCents]);
const exactKey = (account: string, row: Comparable) =>
  JSON.stringify([text(account), row.date, row.amountCents, text(row.description)]);

const add = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

/** Marks rows in file order. `seen` holds the highest count from any one source so far. */
export function markDuplicates(
  existing: AccountRows<Comparable>[],
  files: AccountRows<DraftRow>[]
): AccountRows<DraftRow>[] {
  const seen = new Map<string, number>();
  const seenLoose = new Map<string, number>();
  for (const group of existing) {
    for (const row of group.rows) {
      add(seen, exactKey(group.account, row));
      add(seenLoose, looseKey(group.account, row));
    }
  }

  return files.map((file) => {
    const inFile = new Map<string, number>();
    const exactInFile = new Map<string, number>();
    for (const row of file.rows) {
      if (row.state === "invalid") continue;
      const key = exactKey(file.account, row);
      if ((exactInFile.get(key) ?? 0) < (seen.get(key) ?? 0)) add(exactInFile, key);
    }
    // Stored rows already explained by an exact match cannot also explain a different row.
    const spareLoose = new Map(seenLoose);
    for (const [key, count] of exactInFile) {
      const [account, date, cents] = JSON.parse(key);
      const loose = JSON.stringify([account, date, cents]);
      spareLoose.set(loose, (spareLoose.get(loose) ?? 0) - count);
    }

    const added: DraftRow[] = [];
    const rows = file.rows.map((row): DraftRow => {
      if (row.state === "invalid") return { ...row, include: false };
      const key = exactKey(file.account, row);
      add(inFile, key);
      if ((inFile.get(key) ?? 0) <= (seen.get(key) ?? 0)) {
        return { ...row, state: "duplicate", include: false };
      }
      added.push(row);
      const loose = looseKey(file.account, row);
      const spare = spareLoose.get(loose) ?? 0;
      if (spare > 0) {
        spareLoose.set(loose, spare - 1);
        return { ...row, state: "possible_duplicate", include: false };
      }
      return { ...row, state: "new", include: true };
    });

    for (const row of added) {
      add(seen, exactKey(file.account, row));
      add(seenLoose, looseKey(file.account, row));
    }
    return { account: file.account, rows };
  });
}
```

`possible_duplicate` rows are excluded by default but always listed for review.

Commit: `feat: detect duplicate import rows by count`

### Task 3: CSV parsing, layout fingerprint and row building

**Files:** Create `lib/imports/csv.ts`; test `lib/__tests__/imports-csv.test.ts`

Move `guessHasHeader`, `inferMapping` and their helpers out of `ImportClient.tsx` into this module and import them back, so there is one copy. Then add:

- `parseCsv(text): { headers: string[]; hasHeader: boolean; rows: Record<string, string>[] }`. Strip a BOM. Headerless files use `Column 1..n`. Skip preamble lines before the first row that looks like a header or data.
- `layoutFingerprint(headers, hasHeader, sampleRows): string`. SHA-256 of normalised headers. For headerless files, hash the column count and each column's type (`date`, `amount`, `text`, `empty`), because `Column 1..n` alone collides between banks.
- `buildRows(rows, mapping): DraftRow[]`. Uses `parseCents` and `normalizeDateToISO`. Debit is always negative and credit always positive. An unparseable date or amount gives `state: "invalid"`, never a silently dropped row.
- `inferMapping` must map `balance` to `balance`, not fall through.

Tests: headered, headerless, BOM, preamble, debit/credit columns with one side blank or `0.00`, inverted signs, DD/MM/YYYY, invalid rows, and two different headerless layouts with different fingerprints.

Commit: `refactor: share csv parsing between client and server`

### Task 4: AI clients

**Files:** Create `lib/ai/openrouter.ts`, `lib/ai/extract.ts`, `lib/ai/decide.ts`; test `lib/__tests__/ai-clients.test.ts` (mock `fetch`). Modify `.env.example`.

```ts
// openrouter.ts
export const EXTRACT_MODEL = () =>
  process.env.OPENROUTER_MODEL || "deepseek/deepseek-v4.1-flash-1214";
export const DECISION_MODEL = () =>
  process.env.OPENROUTER_DECISION_MODEL || "typesafe/jev-1.13";

/** Financial data: only zero-retention endpoints that do not collect prompts. */
const PRIVACY = { zdr: true, data_collection: "deny" } as const;

export async function postOpenRouter(
  path: "chat/completions" | "decisions",
  body: Record<string, unknown>,
  provider: Record<string, unknown> = {}
): Promise<unknown> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OpenRouter API key not configured.");
  const response = await fetch(`https://openrouter.ai/api/v1/${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(45_000),
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
      "X-Title": "Tandemly",
    },
    body: JSON.stringify({ ...body, provider: { ...provider, ...PRIVACY } }),
  });
  if (!response.ok) {
    let detail = "";
    try {
      const payload = await response.json();
      detail = payload?.error?.message || JSON.stringify(payload);
    } catch { /* no parseable body */ }
    console.error(`OpenRouter request failed: ${response.status}`, detail);
    throw new Error(`OpenRouter request failed: ${response.status}`);
  }
  return response.json();
}
```

```ts
// extract.ts
import { z } from "zod";
import { EXTRACT_MODEL, postOpenRouter } from "./openrouter";

const ChatResponse = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullish(),
    message: z.object({ content: z.string() }),
  })).min(1),
});

export async function extract<T>(
  schema: z.ZodType<T>, name: string, system: string, user: string
): Promise<T> {
  const payload = await postOpenRouter("chat/completions", {
    model: EXTRACT_MODEL(),
    temperature: 0,
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    response_format: {
      type: "json_schema",
      json_schema: { name, strict: true, schema: z.toJSONSchema(schema) },
    },
  }, { require_parameters: true });
  const choice = ChatResponse.parse(payload).choices[0];
  if (choice.finish_reason === "length") throw new Error("AI output was cut off.");
  return schema.parse(JSON.parse(choice.message.content));
}
```

```ts
// decide.ts
import { z } from "zod";
import { DECISION_MODEL, postOpenRouter } from "./openrouter";

export const NONE = "none";
export type ChoiceQuestion = { instructions: string; options: { key: string; description: string }[] };
export type Decision = { choice: string; probability: number } | null;

const Answers = z.object({ answers: z.record(z.string(), z.unknown()) });
const ChoiceAnswer = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number()).optional(),
  confidence: z.number().optional(),
});

/** Returns null for a question when unsure, refused, or when the request fails. */
export async function decide(
  state: unknown,
  questions: Record<string, ChoiceQuestion>,
  threshold = 0.8
): Promise<Record<string, Decision>> {
  const unsure = Object.fromEntries(Object.keys(questions).map((id) => [id, null]));
  try {
    const payload = await postOpenRouter("decisions", {
      model: DECISION_MODEL(),
      state,
      questions: Object.fromEntries(Object.entries(questions).map(([id, question]) => [id, {
        type: "choice",
        instructions: question.instructions,
        criteria: {
          ...Object.fromEntries(question.options.map((o) => [o.key, o.description])),
          [NONE]: "None of the other options clearly fits.",
        },
      }])),
    });
    const { answers } = Answers.parse(payload);
    return Object.fromEntries(Object.entries(questions).map(([id, question]) => {
      const parsed = ChoiceAnswer.safeParse(answers[id]);
      if (!parsed.success) return [id, null];
      const { choice, probabilities, confidence } = parsed.data;
      const probability = probabilities?.[choice] ?? confidence ?? 0;
      const known = question.options.some((o) => o.key === choice);
      return [id, known && probability >= threshold ? { choice, probability } : null];
    }));
  } catch (error) {
    console.error("Decision request failed:", error instanceof Error ? error.message : "unknown");
    return unsure;
  }
}
```

Use generated option keys (`a0`, `a1`), never raw account or category names. Check question-count and key limits in the [Decisions schema reference](https://openrouter.ai/docs/guides/features/decisions-schema.md) before fixing the batch size in Task 6. The 0.8 threshold is a starting point to tune on real files.

Tests: both privacy flags always sent and not overridable; correct endpoint per client; malformed output rejected; truncated output rejected; `none`, unknown key, low probability, `refusal`, and HTTP failure all give `null`.

Then switch `suggest-mapping`, `imports`, `cash-logs/process` and `extractors/pdf.ts` to `EXTRACT_MODEL()` and `postOpenRouter`, removing every `xiaomi/mimo-v2-flash:free` default. Update `CLAUDE.md`, which documents that default.

Commit: `feat: add zero-retention AI clients`

### Task 5: PDF statements with a balance check

**Files:** Modify `lib/extractors/pdf.ts`; create `lib/imports/statement.ts`; test `lib/__tests__/imports-statement.test.ts`; update `extractors.test.ts`

Return `{ rows, openingBalance, closingBalance, accountHint, isCreditCard }` through `extract()`. Keep the dynamic `import("pdf-parse")`.

```ts
export function checkStatement(
  opening: number | null, closing: number | null, amounts: number[], isCreditCard: boolean
): "ok" | "mismatch" | "unavailable" {
  if (opening === null || closing === null) return "unavailable";
  const movement = amounts.reduce((sum, cents) => sum + cents, 0);
  // A card statement shows the amount owed, so spending raises the balance.
  return closing - opening === (isCreditCard ? -movement : movement) ? "ok" : "mismatch";
}
```

`mismatch` and `unavailable` appear on the file as different messages. The new routes need the PDF worker too: add them to `outputFileTracingIncludes` in `next.config.js`, or PDFs will work locally and fail on Vercel.

Commit: `feat: verify pdf statement totals`

### Task 6: Account matching and categories

**Files:** Create `lib/imports/match-account.ts`, `lib/imports/categorise.ts`; test each in `lib/__tests__/`

`matchAccount` tries in order, stopping at the first clear answer:

1. A remembered account hint: account number in the file, stored as a hash plus last 4 digits.
2. A remembered layout that has only ever been used with **one** account.
3. Exactly one account with overlapping stored transactions.
4. Jev, choosing among known accounts using file name, masked hint and five sample descriptions.
5. Otherwise a `DraftQuestion`, which also allows a new account name.

Test that two accounts sharing one bank layout produce a question, not a guess.

`categorise`: reuse the category of the most recent exact description match, else Jev in batches kept under 32,000 bytes, else `Uncategorised` with `categoryConfident: false`. Keep a category supplied by the file if it is a known workspace category.

Commit: `feat: match import accounts and categories`

### Task 7: Collections, deletion and export

**Files:** Create `scripts/appwrite-schema-import-drafts.mjs`; modify `lib/collection-names.ts`, its test, `app/api/account/route.ts`, `app/api/account/export/route.ts`, `docs/APPWRITE_SETUP.md`

Copy the pattern in `scripts/appwrite-schema-import-presets.mjs`. The script must be safe to re-run.

- `import_drafts`: `workspace_id`, `created_by`, `status`
- `import_draft_files`: `workspace_id`, `draft_id`, `file_name`, `file_type`, `status`, `account`, `owner`, `fingerprint`, `mapping`, `rows` (JSON, size 2,000,000), `warnings`, `questions`
- `import_memory`: `workspace_id`, `kind`, `key`, `value`
- `imports`: add optional `draft_id`
- Indexes on `workspace_id`, `draft_id`, and unique `workspace_id + kind + key`

Account deletion and data export must cover all three new collections.

**Needs William:** run the script against the real Appwrite project before deploying.

Commit: `feat: add import draft collections`

### Task 8: Draft API

**Files:** Create `lib/imports/drafts.ts` and routes under `app/api/import-drafts/`; extend `lib/validations.ts`, `lib/rate-limit.ts`; tests beside the routes, following `app/api/transactions/__tests__/route.test.ts`

- `POST /api/import-drafts`: create
- `POST /api/import-drafts/[id]/files`: one CSV or PDF, max 4 MB, through Tasks 3 to 6. Add an `importFile` rate limit of 30 per minute.
- `GET /api/import-drafts/[id]`: files, with duplicates recomputed across the whole draft
- `PATCH /api/import-drafts/[id]`: account, owner, mapping, row `include` or category; saves answers to `import_memory`

Load stored transactions by workspace and the draft's date range, using `Query.cursorAfter()` pages. Scope every draft and file lookup by `workspace_id`; test that another workspace's draft returns 404.

A manual row choice must survive recomputation: store it as an override, separate from the computed state.

Commit: `feat: add import draft api`

### Task 9: Commit and undo

**Files:** Create `app/api/import-drafts/[id]/commit/route.ts`, `undo/route.ts`, `lib/imports/delete-import.ts`; tests beside the routes

Commit rules:

- Refuse with 409 while any question is open or any file is processing.
- Import ID is the draft file ID. Transaction ID is `${draftFileId}_${row.index}`, within Appwrite's 36-character limit. A 409 on create for that ID means it was already written.
- Re-check duplicates against stored data, **ignoring transactions from this draft's own import IDs**. Otherwise a retry sees its half-saved rows as duplicates and skips the rest.
- If the re-check finds new duplicates, return 409 so the screen refreshes; never save something different from what was approved.
- Write in groups of 25, as the current import does. Set `maxDuration`, and let the client call again to resume a `committing` draft.

Undo: move the delete logic out of `app/api/imports/[id]/route.ts` into `delete-import.ts`, use it from both places, and delete only imports with this `draft_id`. Requires `delete` permission.

Tests: failure halfway then retry gives each row exactly once; undo leaves other imports alone; concurrent commits do not double up.

Commit: `feat: commit and undo import drafts`

### Task 10: Review screen

**Files:** Create `app/(shell)/import-hub/CatchUpClient.tsx`, `CatchUpReview.tsx`; modify `ImportHubClient.tsx`, `page.tsx`, `app/globals.css`; test `app/(shell)/import-hub/__tests__/CatchUpClient.test.tsx`

- Multi-file drop zone (`multiple`, `.csv,.pdf`), uploading three files at a time with per-file status and retry.
- **Needs your input** first, then transactions grouped by account: "42 new, 118 already saved, 2 to check".
- Duplicates collapsed, with a per-row "Import anyway".
- Column mapping hidden behind "Fix columns", shown automatically only when mapping failed.
- One "Save 42 transactions" button, then a success message with "Undo".
- The existing flow stays under "Import one file manually".
- Use `apiFetch`, `<DetailPanel>` for row details, and a layout that works at 380px wide.

Tests: one failed file does not block others; save is disabled while a question is open; the count on the button matches included rows.

Commit: `feat: add catch-up import screen`

### Task 11: Verify

Run separately, all must pass:

```sh
npm test
npx eslint app/ lib/
npx tsc --noEmit
npm run build
```

Then in a browser, at desktop and phone width: drop overlapping CSVs plus a PDF, answer a question, save, drop the same files again and confirm **0 new**, then undo.

**Needs William:** two or three real exports with names and numbers redacted, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` updated in Vercel if set, and OpenRouter privacy set to **ZDR only**.
