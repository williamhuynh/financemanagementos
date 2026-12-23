"use client";

import { useState } from "react";
import { formatDate } from "../../../lib/format-date";
import { UNCATEGORISED, type ReviewRow } from "../../../lib/imports/types";
import type { ShopGroup, WorthALook } from "../../../lib/imports/worth-a-look";
import CatchUpRows, { CategorySelect, formatAmount, type RowProps } from "./CatchUpRows";

const SHOPS_SHOWN = 10;

type Props = RowProps & { look: WorthALook; possible: ReviewRow[]; invalid: ReviewRow[] };

/** The few things in a file that need a person, so the rest can stay closed. */
export default function CatchUpWorthALook(props: Props) {
  const { look, possible, invalid } = props;
  const { jumps, quiet, repeats, large, uncategorised } = look;
  const nothing = [jumps, quiet, repeats, large, uncategorised, possible, invalid].every((list) => list.length === 0);
  if (nothing) return <p className="catch-up-ok">Nothing unusual found</p>;

  return (
    <section className="catch-up-look" aria-label="Worth a look">
      <h3 className="row-title">Worth a look</h3>
      {jumps.length + quiet.length > 0 ? (
        <ul className="catch-up-notes">
          {jumps.map(({ row, cents }) => (
            <li key={row.index}>
              The balance jumps by {formatAmount(Math.abs(cents))} before &quot;{row.description || "No description"}&quot; on{" "}
              {formatDate(row.date)}. A transaction may be missing.
            </li>
          ))}
          {quiet.map(({ from, to, days }) => (
            <li key={from}>No transactions for {days} days, from {formatDate(from)} to {formatDate(to)}.</li>
          ))}
        </ul>
      ) : null}
      {possible.length > 0 ? (
        <CatchUpRows
          {...props}
          open
          title={`Possible duplicates (${possible.length})`}
          note="Same date and amount as a saved transaction, but worded differently. Tick any that are really new."
          rows={possible}
        />
      ) : null}
      {invalid.length > 0 ? (
        <CatchUpRows {...props} open title={`Unreadable rows (${invalid.length})`} note="These will not be saved." rows={invalid} />
      ) : null}
      {repeats.length > 0 ? (
        <CatchUpRows
          {...props}
          title={`Repeated rows (${repeats.length})`}
          note="Same date, amount and wording. Untick any your bank doesn't show twice."
          rows={repeats}
        />
      ) : null}
      {large.length > 0 ? (
        <CatchUpRows {...props} title={`Unusually large (${large.length})`} note="Well above the usual amounts in this file." rows={large} />
      ) : null}
      {uncategorised.length > 0 ? <Uncategorised {...props} shops={uncategorised} /> : null}
    </section>
  );
}

function Uncategorised({ shops, categories, disabled, onChange }: RowProps & { shops: ShopGroup[] }) {
  const [showAll, setShowAll] = useState(false);
  const count = shops.reduce((sum, shop) => sum + shop.rows.length, 0);
  return (
    <details className="catch-up-group">
      <summary>No category yet ({count})</summary>
      <p className="row-sub">One choice covers every row from that shop.</p>
      <ul className="catch-up-shops">
        {(showAll ? shops : shops.slice(0, SHOPS_SHOWN)).map((shop) => (
          <li key={shop.key}>
            <span className="catch-up-description">{shop.name}</span>
            <span className="row-sub">
              {shop.rows.length === 1 ? formatDate(shop.rows[0].date) : `${shop.rows.length} rows`}, {formatAmount(shop.cents)}
            </span>
            <CategorySelect
              label={`Category for every ${shop.name}`} value={UNCATEGORISED} categories={categories} disabled={disabled}
              onChoose={(category) => onChange({ rows: shop.rows.map(({ index }) => ({ index, category })) })}
            />
          </li>
        ))}
      </ul>
      {shops.length > SHOPS_SHOWN && !showAll ? (
        <button className="ghost-btn" type="button" onClick={() => setShowAll(true)}>Show all {shops.length} shops</button>
      ) : null}
    </details>
  );
}
