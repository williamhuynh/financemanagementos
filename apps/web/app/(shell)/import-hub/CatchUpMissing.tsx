import { formatDate } from "../../../lib/format-date";
import type { Missing } from "../../../lib/imports/missing";

type Props = {
  missing: Missing;
  /** Already in the current import, so no longer missing. */
  covered: { accounts: Set<string>; assets: Set<string> };
};

export default function CatchUpMissing({ missing, covered }: Props) {
  const accounts = missing.accounts.filter(({ name }) => !covered.accounts.has(name));
  const assets = missing.assets.filter(({ id }) => !covered.assets.has(id));
  if (accounts.length + assets.length === 0) return null;
  return (
    <section className="catch-up-missing" aria-label="Still missing">
      <div className="row-title">Still missing</div>
      <div className="row-sub">Nothing added in the last 30 days.</div>
      <ul>
        {accounts.map(({ name, lastDate }) => (
          <li key={`account ${name}`}>
            <span>{name}</span>
            <span className="row-sub">Last transaction {formatDate(lastDate)}</span>
          </li>
        ))}
        {assets.map(({ id, name, lastDate }) => (
          <li key={id}>
            <span>{name}</span>
            <span className="row-sub">
              {lastDate ? `Last value ${formatDate(lastDate)}` : "No value yet"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
