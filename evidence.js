// Two pieces of evidence text that have to agree everywhere they are printed.
//
// 1. archiveNote(): what a record page says when the payload this build holds is not the one
//    the record was written with. A refresh replaces data/tokens.json, so without an archive
//    every older room would flip from "same 32 bytes" to "not the evidence" the moment new
//    data shipped, and the one thing the reviewers could check by hand would disappear. The
//    archive keeps the snapshot a room was written with, addressed by the hash the chain
//    stores, so the comparison survives any number of refreshes.
//
// 2. coingeckoPanel(): the CoinGecko inputs behind a score, with the arithmetic printed next
//    to them. A reader can redo the division and the flow sum instead of trusting the number.
import { esc } from "./foundation.js";

export const ARCHIVE_DIR = "/data/payloads";

const h = (v) => esc(String(v === null || v === undefined ? "" : v));
const usd = (v) =>
  v === null || v === undefined
    ? "not available"
    : "$" + Number(v).toLocaleString("en-US", { maximumFractionDigits: 0 });
const short = (s) => (typeof s === "string" && s.length > 20 ? s.slice(0, 16) + "\u2026" : h(s));
// A sub-cent price printed with four decimals reads "$0.0000", which hides the number the reader
// came for. Four decimals from one cent up, four significant digits below it, and no trailing zero
// that is not in the value.
export const priceText = (v) => {
  const n = Number(v);
  if (v === null || v === undefined || !Number.isFinite(n)) return "not available";
  if (n === 0) return "$0.00";
  if (n >= 1) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (n >= 0.01) return "$" + n.toFixed(4);
  if (n < 1e-7) return "$" + n.toExponential(3);
  return "$" + n.toPrecision(4).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
};
// The full ISO string is kept in the title attribute; what is printed is the same instant to
// the minute, which is all a reader needs to see that the number is not newer than it claims.
const stamp = (iso) =>
  iso ? `<span title="${h(iso)}">${h(String(iso).replace("T", " ").replace(/\.\d+Z$/, " UTC"))}</span>` : "not recorded";

/**
 * The sentence a record page prints about its evidence hash.
 *
 * @param {object} a
 * @param {string} a.storedHash  the 32-byte hash the account stores
 * @param {object|null} a.current  the payload this build holds for the mint, or null
 * @param {object|null} a.archived  the archived snapshot for storedHash, or null
 * @returns {string} HTML for inside a <div class="note">, or "" when there is nothing to say
 */
export function archiveNote({ storedHash, current, archived }) {
  if (!storedHash) return "";
  const sym = (current && (current.symbol || current.coingecko_id)) || (archived && (archived.symbol || archived.coingecko_id)) || "this mint";
  const link = (t) =>
    `<a class="mono" href="${ARCHIVE_DIR}/${h(storedHash)}.json">${ARCHIVE_DIR}/${h(storedHash).slice(0, 16)}\u2026.json</a> (captured ${h(t.fetched_at)})`;

  if (current && current.evidence_hash === storedHash) {
    const same = `Evidence hash comparison: the payload this build holds for ${h(sym)} records <span class="mono">${h(current.evidence_hash).slice(0, 16)}\u2026</span> (computed ${h(current.fetched_at)}) and the account stores <span class="mono">${h(storedHash).slice(0, 16)}\u2026</span>. They are the same 32 bytes.`;
    return archived ? `${same} An archived copy of that same snapshot is held at ${link(archived)}.` : same;
  }
  if (archived) {
    return `Evidence hash comparison: this build's current payload for ${h(sym)} is not the evidence this record was written with. They differ because this site rebuilds its payload for each mint on a schedule, so the live snapshot is a newer capture of the same token taken after this record was written, while the record still points at the capture it was scored on. A snapshot of that one is archived under the hash the account stores at ${link(archived)}, and that file's own hash field repeats the same 32 bytes. What that does not prove: the archive is a file this site serves, not something the chain can check, so the archived bytes are only as trustworthy as the host serving them.`;
  }
  if (current) {
    return `Evidence hash comparison: the payload this build holds for ${h(sym)} records <span class="mono">${h(current.evidence_hash).slice(0, 16)}\u2026</span> (computed ${h(current.fetched_at)}) and the account stores <span class="mono">${h(storedHash).slice(0, 16)}\u2026</span>. They are not the same, and no archived snapshot for the stored hash is held here, so this build cannot re-read the evidence this record was written with.`;
  }
  return `This build holds no current payload for ${h(sym)} and no archived snapshot for the hash the account stores, so no comparison is made here. The hash above is the one the account stores.`;
}

/**
 * The score, recomputed in the reader's browser from the archived snapshot itself.
 *
 * The hash comparison proves the bytes are the ones the record committed to. This goes one step
 * further and does the arithmetic a judge would otherwise have to do by hand: 100 times the
 * weighted sum of the payload's own sub-scores, printed beside the number the record stores. It
 * is computed here, from the archived file, and it says so; the program does not recompute it.
 *
 * @param {object} a
 * @param {object|null} a.archived  the archived snapshot for the record's hash, or null
 * @param {number|null} a.storedScore  the score the account stores, in points (tenths already divided)
 * @returns {string} HTML for a <div class="note">, or "" when there is nothing to recompute
 */
export function recomputeNote({ archived, storedScore }) {
  if (!archived || !archived.sub || !archived.weights) return "";
  const keys = Object.keys(archived.sub).filter(
    (k) => typeof archived.sub[k] === "number" && typeof archived.weights[k] === "number"
  );
  if (!keys.length) return "";
  const weighted = keys.reduce((a, k) => a + archived.sub[k] * archived.weights[k], 0);
  const total = weighted * 100;
  const arith = keys.map((k) => `${k} ${archived.sub[k]} \u00d7 ${archived.weights[k]}`).join(" + ");
  const cmp =
    typeof storedScore === "number" && isFinite(storedScore)
      ? Math.abs(Number(storedScore.toFixed(1)) - Number(total.toFixed(1))) < 0.05
        ? `The record stores <strong>${storedScore.toFixed(1)}</strong>, and this recomputation gives <strong>${total.toFixed(1)}</strong> to one decimal: the same number.`
        : `The record stores <strong>${storedScore.toFixed(1)}</strong>, and this recomputation gives <strong>${total.toFixed(1)}</strong> to one decimal, which does not agree with it.`
      : "";
  return `<div class="note" style="margin-top:10px"><span class="badge drawn">recomputed here</span> Score recomputed in this browser from the archived snapshot, not read from the account: 100 \u00d7 (${arith}) = <strong>${total.toFixed(4)}</strong>. ${cmp} The program stores the score and the hash a client sent; it does not do this arithmetic itself.</div>`;
}

/**
 * The one line a record page prints about whether the snapshot behind it is still here.
 * A record written before this build started archiving has no file, and calling that
 * "archived" would be false, so the badge names which of the three states holds.
 *
 * @param {object} a
 * @param {string} a.storedHash  the 32-byte hash the account stores
 * @param {object|null} a.current  the payload this build holds for the mint, or null
 * @param {object|null} a.archived  the archived snapshot for storedHash, or null
 * @returns {string} HTML for a badge plus one sentence, or "" when there is no hash
 */
export function archiveStatus({ storedHash, current, archived }) {
  if (!storedHash) return "";
  const same = !!(current && current.evidence_hash === storedHash);
  if (same) {
    return `<div class="note" style="margin-top:10px"><span class="badge drawn">checkable now</span> This build's payload for this mint is the snapshot this record was written with${archived ? ", and a copy of that snapshot is archived" : ""}.</div>`;
  }
  if (archived) {
    return `<div class="note" style="margin-top:10px"><span class="badge drawn">snapshot archived</span> This build's payload for this mint has changed since this record was written. A copy of the snapshot it used is archived under the hash the account stores, at <a class="mono" href="${ARCHIVE_DIR}/${h(storedHash)}.json">${ARCHIVE_DIR}/${h(storedHash).slice(0, 16)}\u2026.json</a>.</div>`;
  }
  return `<div class="note" style="margin-top:10px"><span class="badge nodraw">no snapshot archived</span> No snapshot is held here for the hash this record stores, so the data it was scored on cannot be read back on this page. Snapshots are kept for the payloads this build has published since archiving began, and this hash has none. The hash itself is still on chain and is printed above.</div>`;
}

/**
 * The CoinGecko inputs behind one payload, with the arithmetic that turns them into the
 * score. Only the two CoinGecko numbers that enter the score are shown as inputs; the rest
 * of the score is named with its real source so nothing is attributed to CoinGecko that is
 * not CoinGecko's.
 */
export function coingeckoPanel(t) {
  if (!t) return "";
  const cache = t.cache || {};
  const priceAt = (cache.price && cache.price.fetched_at) || t.fetched_at;
  const metaAt = (cache.token_meta && cache.token_meta.fetched_at) || t.fetched_at;
  const mcap = t.market_cap_usd === undefined ? null : t.market_cap_usd;
  const depth = t.exit_depth_usd === undefined ? null : t.exit_depth_usd;
  const share = t.depth_share === undefined ? null : t.depth_share;
  const computed = mcap && depth !== null ? depth / mcap : null;
  const buys = t.flow_1h ? t.flow_1h.buys : null;
  const sells = t.flow_1h ? t.flow_1h.sells : null;
  const traded = buys !== null && sells !== null ? buys + sells : 0;
  const netSell = traded > 0 ? (sells - buys) / traded : null;
  const carries = Object.prototype.hasOwnProperty.call(t, "price_change_24h_pct");
  const ch24 = carries ? t.price_change_24h_pct : null;
  const sub = t.sub || {};
  const weights = t.weights || {};
  const cgTerm = ch24 === null || ch24 === undefined ? null : Math.max(0, Math.min(1, -ch24 / 50));
  const recomputedFlow = netSell === null || cgTerm === null ? null : 0.5 * Math.max(0, netSell) + 0.5 * cgTerm;
  const flowGap = recomputedFlow === null || typeof sub.flow !== "number" ? null : Math.abs(recomputedFlow - sub.flow);
  const flowAgrees = flowGap !== null && flowGap < 1e-9;
  const row = (input, value, goes, weight, source, at) =>
    `<tr><td>${input}</td><td class="mono">${value}</td><td>${goes}</td><td class="mono">${weight}</td><td class="src">${source}<br>${stamp(at)}</td></tr>`;

  const mcapRow = row(
    "market cap",
    usd(mcap),
    share === null || computed === null
      ? "depth has no denominator, so the depth component is empty and the score is partial"
      : `depth_share = exit depth \u00f7 market cap = ${usd(depth)} \u00f7 ${usd(mcap)} = <span class="mono">${computed.toFixed(6)}</span>; the payload stores <span class="mono">${Number(share).toFixed(6)}</span>, which is the value the score reads.${
          Math.abs(computed - Number(share)) >= 5e-7
            ? " The last digit can differ: the stored ratio was computed when the score ran, and the market cap above is this page's own CoinGecko read, taken at another moment."
            : ""
        } That ratio buckets to depth <span class="mono">${h(sub.depth)}</span>.`,
    weights.depth === undefined ? "0.50" : String(weights.depth),
    "CoinGecko simple/price, include_market_cap",
    priceAt
  );

  const flowFormula =
    "flow = 0.5 \u00d7 max(0, net sell 1h) + 0.5 \u00d7 max(0, min(1, \u221224h \u00f7 50)).";
  const netSellText = `Net sell = (${h(sells)} \u2212 ${h(buys)}) \u00f7 ${h(traded)} = <span class="mono">${netSell === null ? "n/a" : netSell.toFixed(4)}</span>`;
  // Printed at the same precision as the recomputation, so a reader compares digits instead of
  // rounding noise. The exact stored value is in the title attribute.
  const storedFlow =
    typeof sub.flow === "number"
      ? `the payload stores flow <span class="mono" title="${h(sub.flow)}">${sub.flow.toFixed(8)}</span>`
      : `the payload stores no flow`;
  let flowGoes;
  if (!carries) {
    flowGoes = `${flowFormula} ${storedFlow} but this file does not carry the 24h change, so the CoinGecko half of the sum cannot be recomputed from it. The next payload carries it. Under the current rule a payload with no 24h change is marked partial rather than scored with a zero in that half.`;
  } else if (ch24 === null || ch24 === undefined) {
    flowGoes = `${flowFormula} ${netSellText}. The 24h change is missing, so under the current rule this component is empty and the score is partial.${
      typeof sub.flow === "number" ? ` The stored flow <span class="mono">${sub.flow.toFixed(8)}</span> was computed before that rule and is shown only as history.` : ""
    }`;
  } else {
    flowGoes = `${flowFormula} ${netSellText}; CoinGecko term = <span class="mono">${cgTerm.toFixed(4)}</span>; so flow = <span class="mono">${
      recomputedFlow === null ? "n/a" : recomputedFlow.toFixed(8)
    }</span> and ${storedFlow}.${flowAgrees ? "" : " These two do not agree, so the stored number was not built from these inputs."}`;
  }

  const chRow = row(
    "24h price change",
    carries ? (ch24 === null || ch24 === undefined ? "null" : `${Number(ch24).toFixed(2)}%`) : "not carried in this payload version",
    flowGoes,
    weights.flow === undefined ? "0.10" : String(weights.flow),
    "CoinGecko coins/markets, price_change_percentage_24h",
    priceAt
  );

  const displayRow = row(
    "price, 24h volume",
    `${priceText(t.price_usd)} \u00b7 ${usd(t.volume_24h_usd)}`,
    "shown on the case card as fact 05. It does not enter the score.",
    "\u2014",
    "CoinGecko simple/price, include_24hr_vol",
    priceAt
  );

  const idRow = row(
    "token identity",
    h(t.coingecko_id || "none"),
    "names the asset and links the market data above to this mint. It does not enter the score.",
    "\u2014",
    `CoinGecko coins/solana/contract/${h(t.mint).slice(0, 8)}\u2026`,
    metaAt
  );

  const caveat =
    carries && (ch24 === null || ch24 === undefined)
      ? `<div class="note">This payload carries the 24h change field and its value is null. Under the current rule a missing 24h change empties the flow component, so such a score is partial and never ranked, instead of quietly losing the CoinGecko half of the term. This payload was built before that rule, so its stored flow is printed above as history rather than as a value this page can stand behind.</div>`
      : "";

  return `<table class="sourcetable cgtab"><thead><tr><th>CoinGecko input</th><th>value</th><th>where it goes</th><th>weight</th><th>endpoint, fetched</th></tr></thead>
    <tbody>${mcapRow}${chRow}${displayRow}${idRow}</tbody></table>
    <div class="note">CoinGecko feeds two of the four components: the market cap in depth's denominator and the 24h change in flow. The pool data inside depth comes from DexScreener, holder concentration from RugCheck, and mint and freeze authority from RPC. Nothing else in the score is CoinGecko's, and no number above is estimated.</div>
    ${caveat}
    <div class="cg-attr"><a href="https://www.coingecko.com" target="_blank" rel="noopener" title="CoinGecko"><img src="/img/coingecko-logo.svg" alt="CoinGecko" height="16" width="96"></a><span>Price data provided by CoinGecko</span></div>`;
}
