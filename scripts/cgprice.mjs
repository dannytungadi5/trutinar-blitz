// One price call, in one place, so the score, the outcome collector and the rule example
// cannot drift onto different endpoints. The Pro key makes it the pro host, exactly as the
// payload generator does it.
// The Long Tail key is a pro key: CoinGecko answers error_code 10010 ("If you are using Pro API
// key, please change your root URL") if it is sent to the public host, so a key means the pro host
// and the pro header. Without a key the public host is used and rate limits are reported, not hidden.
const CG_KEY = process.env.COINGECKO_API_KEY || "";
const CG_BASE = CG_KEY ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";

export const priceUrl = (coingeckoId) =>
  `${CG_BASE}/coins/markets?vs_currency=usd&ids=${encodeURIComponent(coingeckoId)}&price_change_percentage=24h`;

export async function priceNow(coingeckoId) {
  const url = priceUrl(coingeckoId);
  const hdrs = { accept: "application/json" };
  if (CG_KEY) hdrs["x-cg-pro-api-key"] = CG_KEY;
  const res = await fetch(url, { headers: hdrs, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const rows = await res.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  const price = row && typeof row.current_price === "number" ? row.current_price : null;
  if (price === null) throw new Error(`${url} returned no current_price`);
  return { price_usd: price, source_url: url, fetched_at: new Date().toISOString() };
}
