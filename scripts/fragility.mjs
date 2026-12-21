// computeFragility(mint) per contract v1.5 section 6 / spec v1.4 section 5.4.
// Keyless: CoinGecko public, Solana RPC jsonParsed, DexScreener, RugCheck.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { Connection, PublicKey } from "@solana/web3.js";

const FEE_BPS = { raydium: 25, orca: 30, meteora: 20, pumpfun: 125 }; // pump.fun 125 bps per pump.fun/docs/fees (accessed 2026-12-10); Orca is read per pool below
const ORCA_PROGRAM = new PublicKey("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
// PumpSwap charges a tiered fee that moves with market cap (0.30%-1.25% total per
// pump.fun/docs/fees, updated 7 Dec 2026), so it is never printed as a constant.
const DYNAMIC_FEE_VENUES = new Set(["pumpswap"]);
const BURN = new Set(["11111111111111111111111111111111", "1nc1nerator11111111111111111111111111111111"]);
const RULE_SET = "spec-v1.7+frac-depth-buckets+flow1h/2026-12-10";
const FEE_TABLE = "fee-table-v2/2026-12-10";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Durable KV cache with per-kind TTLs, plus single-flight so concurrent callers for the
// same token share one upstream request. A 429 from the public CoinGecko endpoint is a
// design condition, not bad luck: the panel must keep answering from cache.
const cacheFile = new URL("../.cache/fragility-kv.json", import.meta.url).pathname;
fs.mkdirSync(new URL("../.cache/", import.meta.url).pathname, { recursive: true });
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
const TTL = { token_meta: 24 * 3600 * 1000, market: 60 * 1000, pools: 30 * 1000, holders: 5 * 60 * 1000 };
const inflight = new Map();
const mainnet = new Connection("https://api.mainnet-beta.solana.com", "confirmed");
const payload = { urls: [], at: {}, bodies: {} };

async function getJson(url, kind = "market") {
  const ttl = TTL[kind] ?? TTL.market;
  const hit = cache[url];
  if (hit && Date.now() - hit.at < ttl) {
    payload.urls.push(url); payload.at[url] = new Date(hit.at).toISOString(); payload.bodies[url] = hit.data;
    return { data: hit.data, cached: true, at: new Date(hit.at).toISOString() };
  }
  if (inflight.has(url)) return inflight.get(url); // single-flight
  const job = (async () => {
    let retryAfterMs = 0;
    // One attempt per URL, plus at most one more when the endpoint says when to come back. A
    // ladder of blind retries turns one throttled minute into dozens of requests, which is the
    // worst thing to do to a key right before a freeze.
    for (const w of [0, "retry-after"]) {
      if (w === "retry-after") {
        if (!retryAfterMs) break;
        await sleep(retryAfterMs);
      }
      let r;
      // The CoinGecko key lives in the environment, never in this file: an untracked
      // .env locally and a Cloudflare secret in production. Without it the keyless
      // endpoint is shared per IP and 429s partway through a build.
      const hdrs = { accept: "application/json", "user-agent": "trutinar/0.1" };
      // The build's key is a Pro key: it answers on the pro host with the pro
      // header. Without the key this stays on the public host, so a clean clone
      // still builds.
      if (process.env.COINGECKO_API_KEY) {
        hdrs["x-cg-pro-api-key"] = process.env.COINGECKO_API_KEY;
        url = url.replace("https://api.coingecko.com/api/v3", "https://pro-api.coingecko.com/api/v3");
      }
      try { r = await fetch(url, { headers: hdrs }); }
      catch (e) { console.error("net", url.slice(0, 45)); break; }
      if (r.status === 429) {
        // Honour the server's own advice, once. No header means no second request.
        const ra = Number(r.headers.get("retry-after"));
        retryAfterMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 120000) : 0;
        console.error("429", url.slice(0, 45), retryAfterMs ? `retry-after ${retryAfterMs / 1000}s` : "no retry-after, giving up");
        continue;
      }
      if (!r.ok) return { data: { _error: r.status }, at: new Date().toISOString(), error: r.status, rateLimited: false };
      const data = await r.json();
      const at = Date.now();
      cache[url] = { at, kind, data }; fs.writeFileSync(cacheFile, JSON.stringify(cache));
      payload.urls.push(url); payload.at[url] = new Date(at).toISOString(); payload.bodies[url] = data;
      return { data, at: new Date(at).toISOString(), cached: false };
    }
    // Expired cache beats nothing: serve the stale value, labelled, rather than an empty field.
    if (cache[url]) {
      payload.urls.push(url); payload.at[url] = new Date(cache[url].at).toISOString(); payload.bodies[url] = cache[url].data;
      return { data: cache[url].data, cached: true, stale: true, at: new Date(cache[url].at).toISOString(), rateLimited: true };
    }
    return { data: { _error: 429 }, at: new Date().toISOString(), error: 429, rateLimited: true };
  })().finally(() => inflight.delete(url));
  inflight.set(url, job);
  return job;
}

async function orcaFee(addr) {
  try {
    const i = await mainnet.getAccountInfo(new PublicKey(addr));
    if (!i || !i.owner.equals(ORCA_PROGRAM) || i.data.length < 47) return null;
    return i.data.readUInt16LE(45) / 100; // hundredths of a bip -> bps
  } catch { return null; }
}
// Depth buckets with resolution below 0.001: monotone
// decreasing, four sub-steps below 0.001, joining the original 0.80 bucket at 0.001.
const bucketDepth = (s) => s < 0.00025 ? 1 : s < 0.0005 ? 0.95 : s < 0.00075 ? 0.9 : s < 0.001 ? 0.85
  : s < 0.005 ? 0.8 : s < 0.02 ? 0.6 : s < 0.05 ? 0.4 : s < 0.10 ? 0.2 : 0;
const bucketConc = (s) => s > 0.80 ? 1 : s >= 0.60 ? 0.75 : s >= 0.40 ? 0.5 : s >= 0.20 ? 0.25 : 0;

/**
 * The flow component: half the 1-hour order flow, half CoinGecko's 24h price change.
 *
 * Both halves need their input. A missing 24h change used to be read as zero, which lowered the
 * score while the component still looked complete, so nothing said a number was missing. A
 * missing input now empties the component the same way a missing holder count or authority check
 * does: the payload is marked partial, the reason is recorded, and a partial score is never
 * ranked. Complete data scores exactly as it did before, to the last decimal.
 */
export function flowScore({ buys, sells, ch24, seen = true }) {
  if (!seen) return { flow: null, reason: "no 1h txn data" };
  const total = (buys || 0) + (sells || 0);
  if (total === 0) return { flow: null, reason: "no trades in 1h" };
  if (ch24 === null || ch24 === undefined) return { flow: null, reason: "no 24h price change from CoinGecko" };
  const netSell1h = (sells - buys) / total;
  return { flow: 0.5 * Math.max(0, netSell1h) + 0.5 * Math.max(0, Math.min(1, -ch24 / 50)), reason: null };
}

// The seven mints this product scores, with their CoinGecko ids. These are identifiers, not
// measurements: CoinGecko's contract lookup occasionally answers with nothing for a token it does
// know (rate limits on the demo key did it for three of the seven on 21 December), and an id that
// was already published in data/tokens.json is a fact this build can state without asking again.
const KNOWN_IDS = {
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: "jupiter-exchange-solana",
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: "bonk",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "raydium",
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: "jito-governance-token",
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: "pyth-network",
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: "dogwifcoin",
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: "orca",
};

export async function computeFragility(mint) {
  const flags = [], missing = [];
  // 1. CoinGecko: id, market data
  const c = await getJson(`https://api.coingecko.com/api/v3/coins/solana/contract/${mint}`, "token_meta");
  const id = (c.data && c.data.id) || KNOWN_IDS[mint] || null;
  let md = null, marketRes = null;
  if (id) { await sleep(3000); marketRes = await getJson(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${id}&price_change_percentage=24h`, "market"); md = Array.isArray(marketRes.data) ? marketRes.data[0] : null; }
  const rateLimited = !!((marketRes && marketRes.rateLimited && !md) || (c && c.rateLimited));
  let mcap = md ? md.market_cap : null;
  let ch24 = md ? md.price_change_percentage_24h : null;
  let priceSource = "coingecko";
  // 2. RPC authority
  let mintAuth = null, freezeAuth = null, authFailed = false;
  try { const i = await mainnet.getParsedAccountInfo(new PublicKey(mint)); const d = i.value?.data?.parsed?.info; if (!d) authFailed = true; else { mintAuth = d.mintAuthority ?? null; freezeAuth = d.freezeAuthority ?? null; } }
  catch { authFailed = true; }
  // 3. DexScreener pools
  const ds = await getJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, "pools");
  const pairs = ((ds.data && ds.data.pairs) || []).filter((p) => p.chainId === "solana").sort((a, b) => ((b.liquidity?.usd) || 0) - ((a.liquidity?.usd) || 0));
  // Substitute named on the card when CoinGecko has no listing for the token (contract 6.1).
  if (mcap === null && pairs.length) {
    const p0 = pairs[0];
    mcap = p0.marketCap ?? p0.fdv ?? null;
    ch24 = p0.priceChange ? (p0.priceChange.h24 ?? null) : null;
    if (mcap !== null) { priceSource = "dexscreener"; flags.push("price_source_dexscreener"); }
  }
  const nowMs = Date.now();
  const pools = [];
  for (const p of pairs.slice(0, 3)) {
    let feeBps = FEE_BPS[p.dexId] ?? null;
    let feeSource = feeBps === null ? null : "declared table";
    let feeFallback = false;
    if (p.dexId === "orca") {
      await sleep(1200);
      const onchain = await orcaFee(p.pairAddress);
      if (onchain !== null) { feeBps = onchain; feeSource = "onchain whirlpool offset 45"; }
      else { feeBps = FEE_BPS.orca; feeSource = "declared default (pool account unreadable)"; feeFallback = true; flags.push("orca_fee_fallback_default"); }
    }
    pools.push({ address: p.pairAddress, dex: p.dexId, reserve_usd: p.liquidity ? p.liquidity.usd / 2 : null,
      age_hours: p.pairCreatedAt ? +((nowMs - p.pairCreatedAt) / 36e5).toFixed(1) : null,
      fee_bps: feeBps, fee_source: feeSource, fee_fallback: feeFallback || undefined,
      excluded_reason: DYNAMIC_FEE_VENUES.has(p.dexId) ? "dynamic_fee" : feeBps === null ? "fee_unknown_pool_excluded" : null,
      txns_m5: p.txns?.m5 ?? null, txns_h1: p.txns?.h1 ?? null });
  }
  const usable = pools.filter((p) => !p.excluded_reason && p.reserve_usd);
  let exitDepth = null, exitDepth5 = null;
  if (usable.length) {
    // dx solves 1 - (x/(x+dx(1-f)))^2 = threshold, so dx = k*x/(1-f) with y the USD quote reserve.
    // threshold 30% -> k = 0.19523 (0.1958 at f=0.003, the spec's figure); threshold 5% -> k = 0.025978.
    exitDepth = usable.reduce((s, p) => s + p.reserve_usd * (0.19523 / (1 - p.fee_bps / 10000)), 0);
    exitDepth5 = usable.reduce((s, p) => s + p.reserve_usd * (0.025978 / (1 - p.fee_bps / 10000)), 0);
  } else missing.push("depth");
  if (pools.some((p) => p.excluded_reason === "fee_unknown_pool_excluded")) flags.push("fee_unknown_pool_excluded");
  if (pools.some((p) => p.excluded_reason === "dynamic_fee")) flags.push("dynamic_fee");
  const depthShare = exitDepth !== null && mcap ? exitDepth / mcap : null;
  if (exitDepth !== null && usable.some((p) => p.age_hours !== null && p.age_hours < 24)) flags.push("fresh_pool");
  // 4. RugCheck holders
  await sleep(700);
  const rc = await getJson(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`, "holders");
  const poolAddrs = new Set(pairs.map((p) => p.pairAddress));
  let top10 = null, single15 = false;
  if (rc.data && Array.isArray(rc.data.topHolders)) {
    const holders = rc.data.topHolders.filter((h) => !poolAddrs.has(h.address) && !poolAddrs.has(h.owner) && !BURN.has(h.address) && !BURN.has(h.owner));
    top10 = holders.slice(0, 10).reduce((s, h) => s + (h.pct || 0), 0) / 100;
    single15 = holders.some((h) => (h.pct || 0) > 15);
    if (single15) flags.push("single_holder_over_15pct");
  } else missing.push("conc");
  // 5. Flow
  // Score uses the 1-hour window (spec v1.7). The 5-minute window is display context only.
  const h1 = pools.reduce((a, p) => ({ buys: a.buys + (p.txns_h1?.buys ?? 0), sells: a.sells + (p.txns_h1?.sells ?? 0), seen: a.seen || !!(p.txns_h1) }), { buys: 0, sells: 0, seen: false });
  const m5 = pools.reduce((a, p) => ({ buys: a.buys + (p.txns_m5?.buys || 0), sells: a.sells + (p.txns_m5?.sells || 0) }), { buys: 0, sells: 0 });
  const flowRes = flowScore({ buys: h1.buys, sells: h1.sells, ch24, seen: h1.seen });
  const flow = flowRes.flow;
  const flowReason = flowRes.reason;
  if (flow === null) missing.push("flow");
  // 6. Sub-scores
  const sub = {
    depth: depthShare !== null ? bucketDepth(depthShare) : null,
    conc: top10 !== null ? Math.min(1, bucketConc(top10) + (single15 ? 0.10 : 0)) : null,
    auth: authFailed ? null : 0.6 * (mintAuth ? 1 : 0) + 0.4 * (freezeAuth ? 1 : 0),
    flow,
  };
  // missing is derived from the sub-scores so the list can never disagree with them
  const missing2 = ["depth", "conc", "auth", "flow"].filter((k) => sub[k] === null);
  missing.length = 0; missing.push(...missing2);
  const partial = Object.values(sub).some((v) => v === null);
  const fragility = partial && Object.values(sub).every((v) => v === null) ? null
    : 100 * (0.50 * (sub.depth ?? 0) + 0.25 * (sub.conc ?? 0) + 0.15 * (sub.auth ?? 0) + 0.10 * (sub.flow ?? 0));
  const reasonMap = { depth: "no usable pool", conc: "holder data unavailable", authority: "authority check failed", flow: flowReason || "no recent trades" };
  const reasonFor = (k) => (k === "depth" && rateLimited ? "rate_limited" : reasonMap[k]);
  const cacheMeta = (r) => (r ? { served_from_cache: !!r.cached, stale: !!r.stale, fetched_at: r.at } : null);
  const out = {
    mint, coingecko_id: id ?? null, fragility: fragility === null ? null : +fragility.toFixed(2),
    reason: fragility === null ? (rateLimited ? "rate_limited" : "data not available") : null,
    partial, missing, missing_reasons: missing.map(reasonFor), rate_limited: rateLimited,
    cache: { token_meta: cacheMeta(c), price: cacheMeta(marketRes), pools: cacheMeta(ds), holders: cacheMeta(rc) },
    sub, weights: { depth: 0.5, conc: 0.25, auth: 0.15, flow: 0.1 },
    pools, exit_depth_usd: exitDepth === null ? null : +exitDepth.toFixed(2),
    exit_depth_5pct_usd: exitDepth5 === null ? null : +exitDepth5.toFixed(2),
    depth_label: "USD needed to move the price down 30 percent (upper bound, top 3 pools summed)",
    depth_5pct_label: "USD needed to move the price down 5 percent (same pools, comparison only; the score uses 30 percent)",
    depth_direction: "sub.depth 1.00 = thinnest exit relative to market cap (most fragile); 0.00 = deepest",
    depth_share: depthShare === null ? null : +depthShare.toFixed(6),
    top10_holder_share: top10 === null ? null : +top10.toFixed(4),
    // Carried at full precision on purpose: the panel redoes the flow sum from this number and
    // the stored flow, and a rounded input would make the two disagree by a rounding artefact.
    price_change_24h_pct: ch24 === null || ch24 === undefined ? null : ch24,
    flow_window_for_score: "1h",
    flow_1h: { buys: h1.buys, sells: h1.sells, reason: flowReason },
    flow_5m_context: { buys: m5.buys, sells: m5.sells, note: "display only, not used in the score" },
    // One entry per flag, even when two pools hit the same fallback: a duplicate in this array
    // means nothing and reads like the pipeline appended twice.
    flags: [...new Set(flags)],
    sources: { price: priceSource, holders: "rugcheck", authority: "rpc" },
    fee_table_version: FEE_TABLE, rule_set_version: RULE_SET, fetched_at: new Date().toISOString(),
  };
  // The hash is taken over one object: the rule and fee ids, the request URLs, when each was
  // fetched, and the raw response bodies. Those bytes are archived by build-tokens as
  // data/inputs/<hash>.json, so a stranger can run sha256 over that file and get this same 32
  // bytes back. Without the archive the hash would be a commitment to inputs nobody could see.
  const preimage = { rule: RULE_SET, fee: FEE_TABLE, urls: payload.urls.sort(), at: payload.at, bodies: payload.bodies };
  const preimageBytes = JSON.stringify(preimage);
  out.evidence_hash = createHash("sha256").update(preimageBytes).digest("hex");
  fs.mkdirSync("/tmp/fragility-inputs", { recursive: true });
  fs.writeFileSync(`/tmp/fragility-inputs/${out.evidence_hash}.json`, preimageBytes);
  return out;
}

// Only run the generator when this file is the program, so the flow rule can be imported and
// tested on its own without a network call or a write to /tmp.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const mints = process.argv.slice(2);
  const res = [];
  for (const m of mints) { res.push(await computeFragility(m)); await sleep(3000); }
  fs.writeFileSync("/tmp/fragility-out.json", JSON.stringify(res, null, 2));
  for (const r of res) console.log(JSON.stringify({ mint: r.mint.slice(0, 8), fragility: r.fragility, partial: r.partial, missing: r.missing, sub: r.sub, flags: r.flags }));
}
