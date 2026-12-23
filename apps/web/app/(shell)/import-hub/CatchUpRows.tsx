"use client";

import { useState } from "react";
import { formatDate } from "../../../lib/format-date";
import type { ReviewRow } from "../../../lib/imports/types";
import type { FileChange } from "./CatchUpFile";

const ROWS_SHOWN = 50;

export type RowProps = { categories: string[]; disabled: boolean; onChange: (change: FileChange) => void };

export const formatAmount = (cents: number) =>
  `${cents < 0 ? "-" : ""}${(Math.abs(cents) / 100).toLocaleString("en-AU", { minimumFractionDigits: 2 })}`;

export function CategorySelect({ label, value, categories, disabled, onChoose }: {
  label: string; value: string; categories: string[]; disabled: boolean; onChoose: (category: string) => void;
}) {
  return (
    <select
      className="mapping-select" aria-label={label} value={value} disabled={disabled}
      onChange={(event) => onChoose(event.target.value)}
    >
      {categories.includes(value) ? null : <option value={value}>{value}</option>}
      {categories.map((category) => <option key={category} value={category}>{category}</option>)}
    </select>
  );
}

export default function CatchUpRows({ title, note, rows, open, categories, disabled, onChange }: RowProps & {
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
                  <CategorySelect
                    label={`Category for ${row.description || "transaction"}`}
                    value={row.category} categories={categories} disabled={disabled}
                    onChoose={(category) => onChange({ rows: [{ index: row.index, category }] })}
                  />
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
