async function fetchWithTimeout(url: string, timeoutMs = 6000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal
    });
    return response;
  } finally {
    clearTimeout(timeout);
  }
}

/** Today's rate for turning one unit of a currency into the home currency. */
export async function fetchHomeCurrencyRate(fromCurrency: string, homeCurrency: string) {
  const normalizedFrom = fromCurrency.toUpperCase();
  const normalizedHome = homeCurrency.toUpperCase();
  if (normalizedFrom === normalizedHome) {
    return { rate: 1, source: "local" };
  }
  const appId = process.env.OPEN_EXCHANGE_RATES_APP_ID;
  if (!appId) {
    throw new Error("Missing OPEN_EXCHANGE_RATES_APP_ID.");
  }

  // openexchangerates uses USD as base — fetch both currencies relative to USD
  const symbols = new Set([normalizedFrom, normalizedHome]);
  symbols.delete("USD"); // USD is always the base, no need to request it
  const symbolsParam = Array.from(symbols).join(",");

  const url = new URL("https://openexchangerates.org/api/latest.json");
  url.searchParams.set("app_id", appId);
  if (symbolsParam) {
    url.searchParams.set("symbols", symbolsParam);
  }

  const response = await fetchWithTimeout(url.toString());
  if (!response.ok) {
    throw new Error(`openexchangerates.org (${response.status})`);
  }
  const data = (await response.json()) as { rates?: Record<string, number> };
  const rates = data.rates ?? {};

  // USD base rate is implicitly 1
  const homeRate = normalizedHome === "USD" ? 1 : rates[normalizedHome];
  const fromRate = normalizedFrom === "USD" ? 1 : rates[normalizedFrom];

  if (!homeRate || !Number.isFinite(homeRate)) {
    throw new Error(`openexchangerates.org (missing ${normalizedHome} rate)`);
  }
  if (!fromRate || !Number.isFinite(fromRate)) {
    throw new Error(`openexchangerates.org (missing ${normalizedFrom} rate)`);
  }

  // Cross rate: how many home currency units per 1 fromCurrency unit
  return { rate: homeRate / fromRate, source: "openexchangerates.org" };
}
