// Fragility panel: keyless CoinGecko (price/mcap/FDV/volume/5m change), RPC (mint+freeze authority),
// DexScreener (pools, reserves, pairCreatedAt, txns.m5), RugCheck (topHolders/totalHolders, no score).
import fs from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";

const MINTS = process.argv.slice(2);
const CACHE = "/tmp/fragility-cache.json";
const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, "utf8")) : {};
const rpc = new Connection("https://api.devnet.solana.com", "confirmed");
const mainnet = new Connection("https://api.mainnet-beta.solana.com", "confirmed");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, tag, opts = {}) {
  const now = Date.now();
  if (cache[url] && now - cache[url].at < 60000) return { ...cache[url].data, _cached: true, _at: new Date(cache[url].at).toISOString() };
  for (const wait of [0, 3000, 8000, 20000]) {
    if (wait) await sleep(wait);
    try {
      const r = await fetch(url, { headers: { accept: "application/json", "user-agent": "trutinar/0.1" }, ...opts });
      if (r.status === 429) { console.error(`${tag} 429, backing off`); continue; }
      const body = await r.json();
      if (!r.ok) return { _error: r.status, _body: body };
      cache[url] = { at: now, data: body };
      fs.writeFileSync(CACHE, JSON.stringify(cache));
      return body;
    } catch (e) { console.error(tag, "err", String(e.message).slice(0, 60)); }
  }
  if (cache[url]) return { ...cache[url].data, _stale: true, _at: new Date(cache[url].at).toISOString() };
  return { _error: "unreachable" };
}

const out = [];
const ids = {};
for (const mint of MINTS) {
  await sleep(3000);
  const c = await get(`https://api.coingecko.com/api/v3/coins/solana/contract/${mint}`, `cg-contract ${mint.slice(0, 6)}`);
  if (c && c.id) { ids[mint] = c.id; cache[`id:${mint}`] = { at: Date.now(), data: { id: c.id } }; }
  else if (cache[`id:${mint}`]) ids[mint] = cache[`id:${mint}`].data.id;
}
await sleep(3000);
const idList = Object.values(ids);
let markets = [];
if (idList.length) {
  const m = await get(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${idList.join(",")}&price_change_percentage=5m`, "cg-markets");
  if (Array.isArray(m)) markets = m;
}
for (const mint of MINTS) {
  const cgId = ids[mint];
  const m = markets.find((x) => x.id === cgId);
  const token = { mint, coingeckoId: cgId || null, fields: {}, missing: [], partial: true, components: [] };
  const put = (name, source, value) => { token.fields[name] = { source, value }; if (value === null || value === undefined) token.missing.push(name); };

  put("price_usd", "coingecko", m ? m.current_price : null);
  put("market_cap_usd", "coingecko", m ? m.market_cap : null);
  put("fdv_usd", "coingecko", m ? m.fully_diluted_valuation : null);
  put("volume_24h_usd", "coingecko", m ? m.total_volume : null);
  put("price_change_5m_pct", "coingecko", m && m.price_change_percentage_5m !== undefined ? m.price_change_percentage_5m : null);

  // RPC: mint + freeze authority (mainnet, where the token lives)
  try {
    const info = await mainnet.getParsedAccountInfo(new PublicKey(mint));
    const d = info.value && info.value.data && info.value.data.parsed && info.value.data.parsed.info;
    put("mint_authority", "rpc-jsonParsed", d ? d.mintAuthority : null);
    put("freeze_authority", "rpc-jsonParsed", d ? d.freezeAuthority : null);
    put("decimals", "rpc-jsonParsed", d ? d.decimals : null);
  } catch (e) { put("mint_authority", "rpc-jsonParsed", null); put("freeze_authority", "rpc-jsonParsed", null); }

  const ds = await get(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, `ds ${mint.slice(0, 6)}`);
  const pairs = (ds && ds.pairs) || [];
  const sol = pairs.filter((p) => p.chainId === "solana").sort((a, b) => ((b.liquidity && b.liquidity.usd) || 0) - ((a.liquidity && a.liquidity.usd) || 0));
  const top = sol[0];
  put("pools_count", "dexscreener", sol.length || null);
  put("top_pool", "dexscreener", top ? top.dexId + " " + top.pairAddress : null);
  put("reserve_usd", "dexscreener", top && top.liquidity ? top.liquidity.usd : null);
  put("pair_created_at", "dexscreener", top ? new Date(top.pairCreatedAt).toISOString() : null);
  const b = top && top.txns && top.txns.m5 ? top.txns.m5.buys : undefined;
  const s5 = top && top.txns && top.txns.m5 ? top.txns.m5.sells : undefined;
  // A zero/zero 5m count means "no trades in 5 minutes", not "no selling pressure".
  // Per the contract a missing component is null with a printed reason, never 0.
  let flow = null, flowReason = null;
  if (b === undefined || s5 === undefined) flowReason = "no recent trades data";
  else if (b + s5 === 0) flowReason = "no trades in 5m";
  else flow = +(s5 / (b + s5)).toFixed(4);
  put("buys_m5", "dexscreener", b === undefined ? null : b);
  put("sells_m5", "dexscreener", s5 === undefined ? null : s5);
  put("flow_sell_share", "dexscreener", flow);
  token.flow_reason = flowReason;

  await sleep(1000);
  const rc = await get(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`, `rc ${mint.slice(0, 6)}`);
  put("total_holders", "rugcheck", rc && rc.totalHolders !== undefined ? rc.totalHolders : null);
  put("top_holders_count", "rugcheck", rc && Array.isArray(rc.topHolders) ? rc.topHolders.length : null);
  token.missing = token.missing.filter((k) => token.fields[k].value === null || token.fields[k].value === undefined);
  token.partial = token.missing.length > 0;
  token.components = [];
  token.status = token.partial ? "partial" : "full";
  out.push(token);
}
console.log(JSON.stringify(out, null, 2));
