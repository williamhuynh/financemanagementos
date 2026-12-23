"use client";

import { useState } from "react";
import { formatDate } from "../../../lib/format-date";
import type { ReviewFile } from "../../../lib/imports/review";
import type { ColumnMapping, ColumnType, ReviewRow } from "../../../lib/imports/types";

export type FileChange = {
  account?: string;
  owner?: string;
  positiveMeans?: "in" | "out";
  swapSign?: true;
  rows?: { index: number; include?: boolean; category?: string }[];
};

type Props = {
  file: ReviewFile;
  accounts: string[];
  categories: string[];
  ownerOptions: string[];
  disabled: boolean;
  canFixColumns: boolean;
  onChange: (change: FileChange) => void;
  onRemove: () => void;
  onFixColumns: (columns: ColumnMapping["columns"]) => void;
};

const NEW_ACCOUNT = "__new__";
const ROWS_SHOWN = 50;

const COLUMN_LABELS: [ColumnType, string][] = [
  ["ignore", "Ignore"], ["date", "Date"], ["description", "Description"], ["amount", "Amount"],
  ["debit", "Money out"], ["credit", "Money in"], ["balance", "Balance"],
  ["category", "Category"], ["currency", "Currency"], ["account", "Account number"],
];

const formatAmount = (cents: number) =>
  `${cents < 0 ? "-" : ""}${(Math.abs(cents) / 100).toLocaleString("en-AU", { minimumFractionDigits: 2 })}`;

export default function CatchUpFile(props: Props) {
  const { file, disabled } = props;
  const [showColumns, setShowColumns] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const byState = (state: ReviewRow["state"]) => file.rows.filter((row) => row.state === state);
  const fresh = byState("new");
  const possible = byState("possible_duplicate");
  const duplicates = byState("duplicate");
  const invalid = byState("invalid");
  const needsColumns = file.questions.includes("columns");
  const needsAccount = file.questions.includes("account");

  const total = (direction: 1 | -1) => file.rows
    .filter((row) => !row.invalid && Math.sign(row.amountCents) === direction)
    .reduce((sum, row) => sum + Math.abs(row.amountCents), 0);

  const summary = [
    `${fresh.length} new`,
    duplicates.length ? `${duplicates.length} duplicate${duplicates.length === 1 ? "" : "s"}` : "",
    possible.length ? `${possible.length} to check` : "",
    invalid.length ? `${invalid.length} unreadable` : "",
  ].filter(Boolean).join(", ");

  return (
    <section className="import-panel" aria-label={file.fileName}>
      <header className="catch-up-head">
        <div className="catch-up-title">
          <div className="row-title">{file.account || file.fileName}</div>
          <div className="row-sub">{file.account ? file.fileName : ""}</div>
        </div>
        <button className="ghost-btn" type="button" disabled={disabled} onClick={props.onRemove}>Remove</button>
      </header>

      {needsColumns ? (
        <p className="catch-up-question">Which columns are the date, description and amount?</p>
      ) : (
        <div className="row-sub">
          {summary}. Money out {formatAmount(total(-1))}, money in {formatAmount(total(1))}.
        </div>
      )}
      {needsColumns || showColumns ? (
        <ColumnPicker {...props} onDone={() => setShowColumns(false)} />
      ) : null}

      {needsAccount ? (
        <AccountPicker {...props} label="Which account is this?" />
      ) : !file.accountSure ? (
        <AccountPicker {...props} label="Is this the right account?" />
      ) : showAccount ? (
        <AccountPicker
          {...props}
          label="Change account to"
          onChange={(change) => {
            setShowAccount(false);
            props.onChange(change);
          }}
        />
      ) : null}

      {file.questions.includes("sign") ? <SignQuestion {...props} /> : null}

      {file.mapping?.invertAmount ? (
        <p className="row-sub">This file shows spending as positive amounts, so money in and out were swapped.</p>
      ) : null}
      {file.balanceCheck === "mismatch" ? (
        <p className="catch-up-warning">
          These transactions don&apos;t add up to the balances in the file. Check for missing or wrong rows.
        </p>
      ) : null}
      {file.balanceCheck === "ok" ? <p className="catch-up-ok">Matches the balances in the file</p> : null}
      {file.warnings.map((warning) => <p key={warning} className="row-sub">{warning}</p>)}

      {possible.length > 0 ? (
        <RowGroup
          {...props}
          open
          title="Possible duplicates"
          note="Same date and amount as a saved transaction, but worded differently. Tick any that are really new."
          rows={possible}
        />
      ) : null}
      {invalid.length > 0 ? (
        <RowGroup {...props} open title="Unreadable rows" note="These will not be saved." rows={invalid} />
      ) : null}
      {fresh.length > 0 ? <RowGroup {...props} title="Show new transactions" rows={fresh} /> : null}
      {duplicates.length > 0 ? (
        <RowGroup {...props} title="Show duplicates" note="Already saved, or in another file here. Tick a row to save it anyway." rows={duplicates} />
      ) : null}

      <div className="catch-up-actions">
        {!needsAccount && file.accountSure ? (
          <button className="ghost-btn" type="button" onClick={() => setShowAccount((shown) => !shown)}>
            {showAccount ? "Keep this account" : "Change account"}
          </button>
        ) : null}
        {!needsColumns && !file.questions.includes("sign") ? (
          <button className="ghost-btn" type="button" disabled={disabled} onClick={() => props.onChange({ swapSign: true })}>
            Swap money in and out
          </button>
        ) : null}
        {!needsColumns && file.sample && props.canFixColumns ? (
          <button className="ghost-btn" type="button" onClick={() => setShowColumns((shown) => !shown)}>
            {showColumns ? "Hide columns" : "Fix columns"}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function AccountPicker({ file, accounts, ownerOptions, disabled, onChange, label }: Props & { label: string }) {
  const [choice, setChoice] = useState(file.account || (accounts.length === 0 ? NEW_ACCOUNT : ""));
  const [name, setName] = useState("");
  const [owner, setOwner] = useState(file.owner || ownerOptions[0] || "Joint");
  const isNew = choice === NEW_ACCOUNT;
  const account = isNew ? name.trim() : choice;
  const options = file.account && !accounts.includes(file.account) ? [file.account, ...accounts] : accounts;

  return (
    <form
      className="catch-up-question"
      onSubmit={(event) => {
        event.preventDefault();
        if (account) onChange(isNew ? { account, owner } : { account });
      }}
    >
      <label>
        {label}
        <select className="mapping-select" value={choice} disabled={disabled} onChange={(event) => setChoice(event.target.value)}>
          <option value="" disabled>Choose an account</option>
          {options.map((option) => <option key={option} value={option}>{option}</option>)}
          <option value={NEW_ACCOUNT}>New account...</option>
        </select>
      </label>
      {isNew ? (
        <>
          <input
            className="field-input" aria-label="New account name" placeholder="Account name" maxLength={120}
            value={name} disabled={disabled} onChange={(event) => setName(event.target.value)}
          />
          <select
            className="mapping-select" aria-label="Account owner"
            value={owner} disabled={disabled} onChange={(event) => setOwner(event.target.value)}
          >
            {ownerOptions.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </>
      ) : null}
      <button className="secondary-btn" type="submit" disabled={disabled || !account}>Confirm</button>
    </form>
  );
}

function SignQuestion({ file, disabled, onChange }: Props) {
  const usable = file.rows.filter((row) => !row.invalid && row.amountCents !== 0);
  const example = usable.find((row) => row.amountCents > 0) ?? usable[0];
  if (!example) return null;
  // The answer is about this example, so turn it into what positive amounts mean.
  const answer = (direction: "in" | "out") => {
    const other = direction === "in" ? "out" : "in";
    onChange({ positiveMeans: example.amountCents > 0 ? direction : other });
  };
  return (
    <div className="catch-up-question">
      <span>Is &quot;{example.description}&quot; for {formatAmount(Math.abs(example.amountCents))} money out or money in?</span>
      <button className="secondary-btn" type="button" disabled={disabled} onClick={() => answer("out")}>Money out</button>
      <button className="secondary-btn" type="button" disabled={disabled} onClick={() => answer("in")}>Money in</button>
    </div>
  );
}

function ColumnPicker({ file, disabled, canFixColumns, onFixColumns, onDone }: Props & { onDone: () => void }) {
  const headers = file.sample?.headers ?? [];
  const [columns, setColumns] = useState<Record<string, ColumnType>>(() =>
    Object.fromEntries(headers.map((header) => [header, file.mapping?.columns[header] ?? "ignore"])));
  const chosen = Object.values(columns);
  const ready = chosen.includes("date") && chosen.includes("description") &&
    (chosen.includes("amount") || chosen.includes("debit") || chosen.includes("credit"));

  if (!canFixColumns) return <p className="row-sub">Remove this file and add it again to choose its columns.</p>;

  return (
    <div className="mapping-grid catch-up-columns">
      {headers.map((header, column) => (
        <label key={header} className="mapping-row">
          <span className="catch-up-title">
            <span className="row-title">{header}</span>
            <span className="row-sub"> {file.sample?.rows.map((row) => row[column]).find(Boolean) ?? ""}</span>
          </span>
          <select
            className="mapping-select" value={columns[header]} disabled={disabled}
            onChange={(event) => {
              const type = event.target.value as ColumnType;
              // Each type belongs to one column, so choosing it here clears it elsewhere.
              setColumns((all) => Object.fromEntries(headers.map((other) => [
                other, other === header ? type : all[other] === type ? "ignore" : all[other],
              ])));
            }}
          >
            {COLUMN_LABELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      ))}
      <button
        className="secondary-btn" type="button" disabled={disabled || !ready}
        onClick={() => {
          onDone();
          onFixColumns(columns);
        }}
      >
        Use these columns
      </button>
    </div>
  );
}

function RowGroup({ title, note, rows, open, categories, disabled, onChange }: Props & {
  title: string; note?: string; rows: ReviewRow[]; open?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(open ?? false);
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? rows : rows.slice(0, ROWS_SHOWN);

  return (
    <details className="catch-up-group" open={isOpen} onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {isOpen ? (
        <>
          {note ? <p className="row-sub">{note}</p> : null}
          <ul className="catch-up-rows">
            {visible.map((row) => (
              <li key={row.index} className={row.include ? "" : "excluded"}>
                <input
                  type="checkbox" checked={row.include} disabled={disabled || row.state === "invalid"}
                  aria-label={`Save ${row.description || "transaction"} on ${formatDate(row.date)}`}
                  onChange={(event) => onChange({ rows: [{ index: row.index, include: event.target.checked }] })}
                />
                <span className="catch-up-date">{formatDate(row.date)}</span>
                <span className="catch-up-description">{row.description || "No description"}</span>
                <span className={`amount ${row.amountCents < 0 ? "negative" : "positive"}`}>
                  {row.invalid ?? formatAmount(row.amountCents)}
                </span>
                {row.include ? (
                  <select
                    className="mapping-select" value={row.category} disabled={disabled}
                    aria-label={`Category for ${row.description || "transaction"}`}
                    onChange={(event) => onChange({ rows: [{ index: row.index, category: event.target.value }] })}
                  >
                    {categories.includes(row.category) ? null : <option value={row.category}>{row.category}</option>}
                    {categories.map((category) => <option key={category} value={category}>{category}</option>)}
                  </select>
                ) : null}
              </li>
            ))}
          </ul>
          {rows.length > visible.length ? (
            <button className="ghost-btn" type="button" onClick={() => setShowAll(true)}>Show all {rows.length}</button>
          ) : null}
        </>
      ) : null}
    </details>
  );
}
