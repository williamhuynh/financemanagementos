# Catch-up Import Design

**Date:** 2026-12-22
**Status:** Approved

## Problem

Updating the app after a gap is slow enough that it stops happening.

- Import handles one file at a time, with account, owner and column mapping chosen again each time.
- Nothing detects duplicates, so overlapping exports double count.
- Asset values are typed in one by one.
- Banks and export formats change, so fixed per-bank templates go stale.

## Goal

Drop in any mix of CSVs, PDFs and screenshots, check one screen, approve once.
Exporting "the last 12 months" from every bank must always be safe.

## User flow

1. **Drop.** Select or drop many files, from a computer or a phone's photo library.
2. **Process.** Each file shows its own progress. One failed file does not block the others.
3. **Review.** One screen with four sections:
   - **Needs your input:** only what could not be settled, e.g. "Which account is this?"
   - **Balances:** old value to new value per asset, with the screenshot alongside. Large changes are flagged. The date defaults to today when none is visible, and is editable.
   - **Transactions:** new rows per account, with a count of skipped duplicates that can be expanded and overridden.
   - **Still missing:** accounts and assets with no update in the last 30 days. Accounts silent for over a year are treated as closed.
4. **Approve.** Nothing reaches transactions or asset values before this. The whole batch can be undone.

## Principles

- **AI interprets, code does the numbers.** For CSVs, AI sees headers and sample rows and returns a column mapping. Code parses every row.
- **Unsure means ask.** A low-confidence decision becomes a question, never a silent guess.
- **AI failure degrades, never blocks.** Manual mapping and typed balances always work.
- **One engine, two entry points.** The UI and the later MCP server call the same functions in `lib/imports/`.

## Models

| Job | Model |
|---|---|
| Read PDF text and screenshots; map unfamiliar CSV columns | `deepseek/deepseek-v4.1-flash-1214` |
| Choose from known options: file's account, screenshot's asset, category, possible duplicate | Latest Jev (`~typesafe/jev-latest`) |

- `lib/ai/extract.ts` wraps DeepSeek through chat completions. Output is validated with Zod.
- `lib/ai/decide.ts` wraps Jev. Jev is a decision model: it takes state plus typed questions and returns typed answers with probabilities. It uses OpenRouter's Decisions API (`POST https://openrouter.ai/api/v1/decisions`), **not** chat completions, so it needs its own client.
- Jev requests send `{ model, state, questions }`. A `choice` question lists options in `criteria` and returns `choice`, `probabilities` and `confidence`; a `noul` question returns the probability a statement is true. An answer can also be a `refusal`, which is treated as unsure.
- Keep each Jev request under about 32,000 bytes of text. Above that it uses a slower, less accurate mode, so transactions are categorised in small batches.
- Every request to both models sets `provider: { zdr: true, data_collection: "deny" }`, so only endpoints listed as zero data retention are used. OpenRouter can also route to "Safety Retention" endpoints, which may keep data for abuse checks; the account's privacy setting must be **ZDR only** to exclude them.
- DeepSeek requests also set `provider.require_parameters: true` with structured output, because not every endpoint supports it.
- Every Jev choice includes a "none of these" option. Answers under a confidence threshold become review questions.
- Model IDs come from `OPENROUTER_EXTRACT_MODEL` and `OPENROUTER_DECISION_MODEL`, defaulting to the models above. The old `OPENROUTER_MODEL` is no longer read, so a stale deployment value cannot override them.
- DeepSeek requests are pinned to one zero-retention provider (`OPENROUTER_EXTRACT_PROVIDER`, default Fireworks).
- The free-model default is removed everywhere, because these requests contain financial data.

## Processing

**CSV and Excel:** parse on the server (Papa Parse, read-excel-file), fingerprint the layout, reuse a remembered mapping, else recognise the columns in code, else ask DeepSeek, then parse all rows in code. In a workbook only the sheet that holds transactions is read, and the others are named on screen. A balance column gives the latest balance.

**PDF:** extract text as today, but also return opening and closing balances. Check that opening balance plus transactions equals closing balance, allowing for the reversed sign on credit cards. A mismatch is shown as a warning on that file.

**Screenshot:** downscale in the browser, then DeepSeek returns the visible balances (label, amount, currency, date if shown). Transactions in a screenshot are not read; use an export for those. A balance shown in another currency is converted to the asset's own when saved.

### Identifying the account

A layout fingerprint identifies the bank's format, not the account: two accounts at one bank export identical headers. The account is chosen from account numbers in the file, file name, remembered answers and overlap with existing transactions. Jev picks among known accounts; otherwise the user is asked.

### Duplicates

- Match on account, ISO date, amount in cents and normalised description.
- Compare **counts**, not presence. Two identical coffees on one day are both real; if one is already stored, one is new.
- Across overlapping files in the same batch, use the highest count from any one file, not the sum.
- Same account, date and amount with a different description is a **possible** duplicate (CSV and PDF wording differ). It is left out by default and shown for review.

### Categories

An exact match on a previously categorised description is reused first. Jev chooses a workspace category for the rest. Low confidence stays "Uncategorised" and goes to the existing review queue.

## Data

New Appwrite collections, all filtered by `workspace_id`:

- **`import_drafts`**: status (`processing`, `ready`, `committing`, `committed`, `undone`), created by, timestamps.
- **`import_draft_files`**: draft ID, file name, type, account, owner, extracted rows, balances, warnings, open questions.
- **`import_memory`**: remembered answers: layout fingerprint to mapping, account hint to account, screenshot label to asset.

`imports` and `asset_values` gain an optional `draft_id`, so a batch can be undone. Existing `import_presets` stay for the manual import. Each person has one open draft at a time.

Uploaded files are **not stored**. They are processed in memory and discarded; the review screen shows the browser's local copy of a screenshot. Reopening a draft on another device shows values without the image.

## API

- `POST /api/import-drafts` creates a draft.
- `POST /api/import-drafts/[id]/files` processes one file per request, which keeps requests small and isolates failures.
- `GET` and `PATCH /api/import-drafts/[id]` read a draft and save answers or edits.
- `POST /api/import-drafts/[id]/commit` and `/undo`.

All routes follow the existing auth, workspace permission, CSRF, rate limit, Zod and audit patterns. The AI rate limit (10 per minute) needs a separate preset for multi-file drops.

Commit re-checks duplicates against current data. Transaction IDs are derived from the draft row, so retrying an interrupted commit cannot create a second copy.

## Phases

1. **Catch-up import:** AI clients, drafts, drop zone, CSV and PDF, account matching, duplicate check, review, commit and undo.
2. **Screenshots and balances:** image reading, asset matching, balance review, "Still missing".
3. **MCP server:** tools to list what is missing, read a draft, answer its questions, propose balances and commit after explicit confirmation. Needs its own login design (OAuth). Claude works on files already uploaded to the app, not on bulk rows pasted through tool calls.
   Built 2026-12-23: see "Claude connector" in `CLAUDE.md`. Connections last 60 days after their last use; access tokens last an hour.

The current import screen stays until phase 1 has been used on real files.

## Testing

- **Unit:** fingerprints, duplicate counting, amount and sign handling, PDF balance check, thresholds.
- **AI clients:** mocked responses, including malformed output, timeouts and low confidence.
- **Commit and undo:** retry after partial failure, undo touching only its own batch, workspace isolation.
- **Real files:** redacted sample exports and screenshots before the old screen is removed.

## Checked on 2026-12-22

- `deepseek/deepseek-v4.1-flash-1214` accepts text and images, and has many zero-retention endpoints. Listed price: US$0.15 per million input tokens, US$0.60 per million output tokens; it varies by provider.
- `typesafe/jev-1.13` has a zero-retention endpoint. Listed price: US$0.042 per million input tokens, output free. Versions 1.14 and 1.16 also exist; the model is configurable, but confidence thresholds need re-tuning when it changes.
- Liabilities: `toSignedAssetValue()` applies the sign from the asset type, so screenshot balances can be stored as positive amounts.
