import { loadAssets } from "./balances";
import { loadRecent, type DraftContext } from "./store";

const DAY = 24 * 60 * 60 * 1000;
const STALE_DAYS = 30;
/** An account silent for longer than this is probably closed. */
const CLOSED_DAYS = 365;

export type MissingItem = { name: string; lastDate: string };
export type Missing = { accounts: MissingItem[]; assets: (MissingItem & { id: string })[] };

/** What has had no update in the last 30 days, longest wait first. */
export async function findMissing(ctx: DraftContext, now = Date.now()): Promise<Missing> {
  const [{ accounts }, assets] = await Promise.all([loadRecent(ctx), loadAssets(ctx)]);
  const daysSince = (date: string) => (date ? (now - Date.parse(date)) / DAY : Infinity);
  const oldestFirst = (a: MissingItem, b: MissingItem) => a.lastDate.localeCompare(b.lastDate);
  return {
    accounts: accounts
      .map(({ name, lastDate }) => ({ name, lastDate }))
      .filter(({ lastDate }) => daysSince(lastDate) > STALE_DAYS && daysSince(lastDate) <= CLOSED_DAYS)
      .sort(oldestFirst),
    assets: assets
      .map(({ id, name, values }) => ({
        id, name, lastDate: values[0] ? new Date(values[0].at).toISOString().slice(0, 10) : "",
      }))
      .filter(({ lastDate }) => daysSince(lastDate) > STALE_DAYS)
      .sort(oldestFirst),
  };
}
