"use client";

import { formatDate } from "../../../lib/format-date";
import type { BalanceChange, ReviewBalance, ReviewScreenshot } from "../../../lib/imports/balances";

type Props = {
  shot: ReviewScreenshot;
  assets: { id: string; name: string; currency: string }[];
  /** This browser's copy. Missing when the import was started on another device. */
  imageUrl?: string;
  disabled: boolean;
  onChange: (balances: BalanceChange[]) => void;
  onRemove: () => void;
};

const formatValue = (cents: number, currency: string) =>
  `${currency} ${(cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2 })}`;

export default function CatchUpScreenshot({ shot, assets, imageUrl, disabled, onChange, onRemove }: Props) {
  const title = shot.institution || "Screenshot";
  const clash = shot.balances.some((balance) => balance.clash);
  return (
    <section className="import-panel" aria-label={title}>
      <header className="catch-up-head">
        <div className="catch-up-title">
          <div className="row-title">{title}</div>
          <div className="row-sub">{shot.fileName}</div>
        </div>
        <button className="ghost-btn" type="button" disabled={disabled} onClick={onRemove}>Remove</button>
      </header>
      {shot.questions.length > 0 ? (
        <p className="catch-up-question">
          {clash ? "Two balances are going to the same asset on the same day. Set one to “Don't save”."
            : "Which asset is this? Choose one below, or remove the screenshot."}
        </p>
      ) : null}
      <div className="catch-up-shot">
        {imageUrl ? (
          <a href={imageUrl} target="_blank" rel="noreferrer" aria-label="Open the full screenshot">
            <img className="catch-up-preview" src={imageUrl} alt="Your screenshot" />
          </a>
        ) : null}
        <ul className="catch-up-balances">
          {shot.balances.map((balance) => (
            <BalanceRow
              key={balance.index}
              balance={balance}
              assets={assets}
              disabled={disabled}
              onChange={(change) => onChange([{ index: balance.index, ...change }])}
            />
          ))}
        </ul>
      </div>
      <p className="row-sub">Asset not listed? Add it on the <a href="/assets">Assets page</a> first.</p>
    </section>
  );
}

type RowProps = {
  balance: ReviewBalance;
  assets: Props["assets"];
  disabled: boolean;
  onChange: (change: Omit<BalanceChange, "index">) => void;
};

function BalanceRow({ balance, assets, disabled, onChange }: RowProps) {
  const asset = assets.find((item) => item.id === balance.assetId);
  const currency = balance.currency || asset?.currency || "";
  const currencies = [...new Set([currency, asset?.currency, "AUD", "USD"])].filter((code): code is string => Boolean(code));
  const amount = (balance.valueCents / 100).toFixed(2);
  const { previous } = balance;

  return (
    <li className={balance.include ? "" : "excluded"}>
      <div className="catch-up-balance-label">{balance.label}</div>
      <div className="catch-up-balance-fields">
        <select
          className="mapping-select" aria-label={`Asset for ${balance.label}`}
          value={balance.assetId} disabled={disabled}
          onChange={(event) => onChange({ assetId: event.target.value })}
        >
          <option value="">Don&apos;t save</option>
          {assets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        {asset ? (
          <>
            <select
              className="mapping-select" aria-label={`Currency for ${balance.label}`}
              value={currency} disabled={disabled}
              onChange={(event) => onChange({ currency: event.target.value })}
            >
              {currencies.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
            <input
              key={`${balance.index} ${amount}`}
              className="field-input" aria-label={`Value for ${balance.label}`} inputMode="decimal"
              defaultValue={amount} disabled={disabled}
              onBlur={(event) => {
                const next = event.target.value.trim();
                if (next && next !== amount) onChange({ amount: next });
                else event.target.value = amount;
              }}
            />
            <input
              key={`${balance.index} ${balance.date}`}
              className="field-input" aria-label={`Date for ${balance.label}`} type="date"
              defaultValue={balance.date} disabled={disabled}
              onBlur={(event) => {
                if (event.target.value && event.target.value !== balance.date) onChange({ date: event.target.value });
                else event.target.value = balance.date;
              }}
            />
          </>
        ) : <span className="amount">{formatValue(balance.valueCents, balance.currency).trim()}</span>}
      </div>
      {asset ? (
        <div className="row-sub">
          {balance.alreadySaved ? "Already saved."
            : previous ? `Was ${formatValue(previous.valueCents, previous.currency)} on ${formatDate(previous.date)}.`
            : "First value for this asset."}
          {currency !== asset.currency ? ` Will be converted to ${asset.currency} at today's rate.` : ""}
          {!balance.alreadySaved && balance.older ? " Older than the latest value, so it only fills in history." : ""}
        </div>
      ) : null}
      {asset && !balance.assetSure ? (
        <div className="catch-up-warning">
          Check this is the right asset.{" "}
          <button className="ghost-btn" type="button" disabled={disabled} onClick={() => onChange({ assetId: asset.id })}>
            It is
          </button>
        </div>
      ) : null}
      {balance.include && balance.bigChange ? (
        <div className="catch-up-warning">This is a big change from last time. Check the asset and the amount.</div>
      ) : null}
    </li>
  );
}
