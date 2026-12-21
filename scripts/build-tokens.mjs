// Turns the fragility generator's output into data/tokens.json, and refuses to write
// anything it cannot stand behind. Run through scripts/generate-tokens.sh, never by hand.
//
// Rules (in force since the payload-freshness fix):
//   1. Both tokens must come back with a number. One null fragility and nothing is written.
//   2. A partial score is not written either: the card would print a number built on empty
//      components, and the evidence hash would then stand for data that was never there.
//   3. fetched_at must be inside the freshness window. An old value that slipped through the
//      generator's cache is not allowed to pass as new.
//   4. Price fields are fetched here, in the same run, so no field in the file is older than
//      fetched_at. If that call fails, nothing is written.
import fs from "node:fs";
import path from "node:path";
import { archiveTokens, archiveInputs } from "./archive-payload.mjs";

const OUT = "/tmp/fragility-out.json";
const DEST = path.join(process.cwd(), "data", "tokens.json");
const WINDOW_MIN = 20; // a generated file older than this is not fresh enough to deploy
const SYMBOL = {
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN": "JUP",
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263": "Bonk",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "Ray",
  "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL": "JTO",
  "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3": "PYTH",
  "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm": "WIF",
  "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE": "Orca",
};
const die = (why) => {
  console.error("REFUSING TO WRITE tokens.json: " + why);
  process.exit(1);
};

if (!fs.existsSync(OUT)) die("the generator wrote no " + OUT);
const rows = JSON.parse(fs.readFileSync(OUT, "utf8"));
if (!Array.isArray(rows) || rows.length !== Object.keys(SYMBOL).length) die(`expected ${Object.keys(SYMBOL).length} tokens, got ${Array.isArray(rows) ? rows.length : "not an array"}`);

for (const r of rows) {
  if (!SYMBOL[r.mint]) die("unexpected mint " + r.mint);
  if (r.fragility === null || r.fragility === undefined) die(`no fragility for ${r.mint} (${r.reason || "no reason given"})`);
  if (r.partial) die(`partial score for ${r.mint}, missing ${JSON.stringify(r.missing)}`);
  if (!r.rule_set_version) die("no rule_set_version for " + r.mint);
  const age = (Date.now() - new Date(r.fetched_at).getTime()) / 60000;
  if (!(age >= 0) || age > WINDOW_MIN) die(`fetched_at for ${r.mint} is ${age.toFixed(1)} minutes old, window is ${WINDOW_MIN}`);
}

// Price, market cap and 24h volume for the card's fifth field, from the same keyless source
// the score already uses. One call for every token, so they share one timestamp.
const ids = rows.map((r) => r.coingecko_id).filter(Boolean);
if (ids.length !== rows.length) die("a token has no coingecko_id, so its price field could not be fetched");
const cgBase = process.env.COINGECKO_API_KEY ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
const cgHdrs = { accept: "application/json", "user-agent": "trutinar/0.1" };
if (process.env.COINGECKO_API_KEY) cgHdrs["x-cg-pro-api-key"] = process.env.COINGECKO_API_KEY;
const url = `${cgBase}/simple/price?ids=${ids.join(",")}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true`;
const priceAt = new Date().toISOString();
let price;
try {
  const res = await fetch(url, { headers: cgHdrs });
  if (!res.ok) die(`price fetch answered ${res.status}`);
  price = await res.json();
} catch (e) {
  die("price fetch failed: " + (e && e.message ? e.message : e));
}

const tokens = rows.map((r) => {
  const p = price[r.coingecko_id] || {};
  if (p.usd === undefined) die(`no price came back for ${r.mint}`);
  return {
    ...r,
    symbol: SYMBOL[r.mint],
    price_usd: p.usd,
    market_cap_usd: p.usd_market_cap ?? null,
    volume_24h_usd: p.usd_24h_vol ?? null,
    price_as_of: priceAt,
    price_source: "coingecko",
  };
});

// Keep the payload that is being replaced before it is replaced. A room stores the hash of the
// payload it opened with, so an archive that only starts after the first refresh would already
// have lost the versions that matter. Failing here stops the deploy: history is not optional.
if (fs.existsSync(DEST)) {
  const prev = JSON.parse(fs.readFileSync(DEST, "utf8"));
  const kept = archiveTokens(prev);
  if (kept.written.length) console.log("archived the payload being replaced: " + kept.written.join(", "));
}
// The preimage of every hash has to be published with it, or the hash stands for inputs nobody
// can check. Missing preimages stop the write, the same way a missing score does.
const inputs = archiveInputs(tokens);
if (inputs.missing.length || inputs.mismatched.length) {
  die(`no usable hash preimage for ${[...inputs.missing, ...inputs.mismatched].join(", ")} (data/inputs/<hash>.json is the file a stranger hashes)`);
}
if (inputs.written.length) console.log("archived the hash preimage: " + inputs.written.join(", "));
archiveTokens(tokens);
fs.writeFileSync(DEST, JSON.stringify(tokens, null, 2) + "\n");
console.log(
  "wrote " + DEST + " · " + tokens.map((t) => `${t.symbol} ${t.fragility} (fetched ${t.fetched_at})`).join(" · ")
);
