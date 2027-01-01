"use client";

import { useMemo, useState } from "react";
import type { ReviewFile } from "../../../lib/imports/review";
import type { ColumnMapping, ColumnType, ReviewRow } from "../../../lib/imports/types";
import type { RowChange } from "../../../lib/imports/row-edits";
import { findWorthALook } from "../../../lib/imports/worth-a-look";
import CatchUpRows, { formatAmount } from "./CatchUpRows";
import CatchUpWorthALook from "./CatchUpWorthALook";

export type FileChange = {
  account?: string;
  owner?: string;
  positiveMeans?: "in" | "out";
  swapSign?: true;
  rows?: RowChange[];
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

const COLUMN_LABELS: [ColumnType, string][] = [
  ["ignore", "Ignore"], ["date", "Date"], ["description", "Description"], ["amount", "Amount"],
  ["debit", "Money out"], ["credit", "Money in"], ["balance", "Balance"],
  ["category", "Category"], ["currency", "Currency"], ["account", "Account number"],
];

export default function CatchUpFile(props: Props) {
  const { file, disabled } = props;
  const [showColumns, setShowColumns] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const byState = (state: ReviewRow["state"]) => file.rows.filter((row) => row.state === state);
  const fresh = byState("new");
  const possible = byState("possible_duplicate");
  const duplicates = byState("duplicate");
  const invalid = byState("invalid");
  const look = useMemo(() => findWorthALook(file.rows), [file.rows]);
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
      {file.balanceCheck === "ok" && look.jumps.length === 0 ? (
        <p className="catch-up-ok">Matches the balances in the file</p>
      ) : null}
      {file.warnings.map((warning) => <p key={warning} className="row-sub">{warning}</p>)}

      {!needsColumns ? <CatchUpWorthALook {...props} look={look} possible={possible} invalid={invalid} /> : null}
      {fresh.length > 0 ? <CatchUpRows {...props} title={`All new transactions (${fresh.length})`} rows={fresh} /> : null}
      {duplicates.length > 0 ? (
        <CatchUpRows
          {...props}
          title={`Duplicates (${duplicates.length})`}
          note="Already saved, or in another file here. Tick a row to save it anyway."
          rows={duplicates}
        />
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
