// One renderer for the payload card. The build calls it from scripts/prerender.mjs to write
// the static card into /check/<mint>, and the page calls it from check-live.js to redraw the
// same card from the payload this build serves. One template, one payload, so the card on the
// page and the card in the HTML cannot drift apart. No DOM here: it returns a string.
import { ageLine, ruleSetLabel, DISCLAIMER, NETWORK, explorerAddress, esc } from "./foundation.js";

export const symOf = (t) => (t.symbol || t.coingecko_id || t.mint.slice(0, 6)).toUpperCase();

const usd = (n) =>
  n === null || n === undefined ? "data not available" : "$" + Math.round(n).toLocaleString("en-US");
const price = (n) =>
  n === null || n === undefined
    ? "data not available"
    : n >= 1
    ? "$" + n.toLocaleString("en-US", { maximumFractionDigits: 4 })
    : "$" + Number(n).toPrecision(4);

/** The five fields, with the same wording and chips the home card uses. */
export function fieldRows(t) {
  const flow1h = t.flow_1h || { buys: 0, sells: 0 };
  const flow5m = t.flow_5m_context || { buys: 0, sells: 0 };
  const topPool = (t.pools || []).find((p) => p.reserve_usd) || null;
  const ageHours = topPool && topPool.age_hours != null ? topPool.age_hours : null;
  const ageText =
    ageHours === null
      ? "pool age not available"
      : ageHours < 24
      ? `${ageHours.toFixed(1)} h old`
      : `${Math.round(ageHours / 24)} days old`;

  const authChip = t.sub.auth === null ? ["watch", "empty"] : t.sub.auth > 0 ? ["flag", "flag"] : ["clean", "clean"];
  const concChip =
    t.top10_holder_share === null ? ["watch", "empty"] : t.top10_holder_share > 0.4 ? ["flag", "flag"] : ["watch", "watch"];
  const poolChip = (t.flags || []).includes("fresh_pool") ? ["watch", "watch"] : ["clean", "clean"];
  const flowChip = flow1h.reason ? ["watch", "empty"] : flow1h.sells > flow1h.buys * 1.2 ? ["flag", "flag"] : ["clean", "clean"];
  const priceChip = t.price_usd == null ? ["watch", "empty"] : ["clean", "clean"];

  return [
    {
      n: "01",
      label: "Mint authority",
      value: t.sub.auth === null ? "Authority not verified" : t.sub.auth >= 0.6 ? "Mint authority still live" : "Mint authority revoked",
      src: `rpc getParsedAccountInfo jsonParsed · ${t.fetched_at}`,
      chip: authChip,
    },
    {
      n: "02",
      label: "Holder concentration",
      value: t.top10_holder_share === null ? "Holder data unavailable" : `Top 10 wallets ${(t.top10_holder_share * 100).toFixed(1)}%`,
      src: `rugcheck topHolders / totalHolders · ${t.fetched_at}`,
      chip: concChip,
    },
    {
      n: "03",
      label: "Pool age & liquidity",
      value: `${ageText} · ${usd(t.exit_depth_usd)} to −30%`,
      src: `dexscreener liquidity / pairCreatedAt · ${t.fetched_at}`,
      chip: poolChip,
    },
    {
      n: "04",
      label: "Sell pressure",
      value:
        flow1h.reason === "no trades in 1h"
          ? "no trades in 1h"
          : flow1h.reason
          ? flow1h.reason
          : `${flow1h.sells} sells vs ${flow1h.buys} buys, 1h`,
      src: `dexscreener txns.h1 (score) · txns.m5 (context: ${flow5m.buys}/${flow5m.sells}) · ${t.fetched_at}`,
      chip: flowChip,
    },
    {
      n: "05",
      label: "Price & volume",
      value: t.price_usd == null ? "Price data unavailable" : `${price(t.price_usd)} · 24h vol ${usd(t.volume_24h_usd)}`,
      src: `${esc(t.price_source || "price source not recorded")} · ${esc(t.price_as_of || t.fetched_at)}`,
      chip: priceChip,
    },
  ];
}

function componentGrid(t) {
  const w = t.weights || {};
  const s = t.sub || {};
  const row = (key, label, what, value) => {
    const shown = value === null || value === undefined ? "empty" : Number(value).toFixed(2);
    const width = value === null || value === undefined ? 0 : Math.max(0, Math.min(100, Number(value) * 100));
    return `<div class="kv" data-component="${key}"><span>${label} · w ${Number(w[key] ?? 0).toFixed(2)} · ${what}</span><span class="cval">${shown}</span></div>
      <div class="sbar"><i style="width:${width.toFixed(0)}%"></i></div>`;
  };
  return `<div class="h2" style="margin-top:18px">Components<span>fixed weights, never renormalised</span></div><div class="subsgrid">${row(
    "depth",
    "depth",
    "exit depth",
    s.depth
  )}${row("conc", "conc", "holder concentration", s.conc)}${row("auth", "auth", "mint authority", s.auth)}${row(
    "flow",
    "flow",
    "sell pressure, 1h",
    s.flow
  )}</div>`;
}

/**
 * The full inner HTML of the payload card for one payload. Everything a reader sees about the
 * number comes from this function, so a change here changes the build card and the live card.
 */
export function payloadCardHTML(t) {
  const partial = !!t.partial;
  const age = ageLine(t.fetched_at);
  const fields = fieldRows(t)
    .map(
      (f) =>
        `<div class="field"><div class="num">${f.n}</div><div><div class="label">${f.label}</div><div class="value">${f.value}</div><div class="src">${f.src}</div></div><div class="chip ${f.chip[0]}">${f.chip[1]}</div></div>`
    )
    .join("");
  return `<div class="strip"><span>Case &middot; token on the table</span><span>mint and pool facts: mainnet &middot; record: devnet</span></div>
<div class="sym">${esc(symOf(t))}</div>
<div class="mint">${esc(t.mint.slice(0, 7))}…${esc(t.mint.slice(-6))}</div>
<div class="rechead">${partial ? "partial score" : "five fields complete"} <span class="badge ${
    partial ? "nodraw" : "drawn"
  }">${partial ? "partial, not ranked" : "full score"}</span></div>
<div class="scoreline"><span class="scorenum ${partial ? "partial" : ""}">${
    t.fragility === null ? "n/a" : t.fragility.toFixed(1)
  }</span>
<div class="cg-attr"><a href="https://www.coingecko.com" target="_blank" rel="noopener" title="CoinGecko"><img src="/img/coingecko-logo.svg" alt="CoinGecko" height="16" width="96"></a><span>Price data provided by CoinGecko</span></div>
<span class="scorenote">fragility at snapshot time · higher is easier to break<br>score window: one hour (txns.h1) · five-minute flow is context only<br>computed ${
    esc(t.fetched_at)
  } · <span id="score-age" data-ts="${esc(t.fetched_at)}">${age.text}</span></span></div>
${componentGrid(t)}
<div class="note">${
    partial
      ? "One or more components are empty, so this score is partial and is never ranked against a full score."
      : "All four components present, so this is a full score."
  }</div>
${fields}
<div class="note" style="margin-top:14px">Evidence hash <span class="mono">${esc(t.evidence_hash)}</span><br><a class="mono" href="/data/payloads/${esc(t.evidence_hash)}.json" target="_blank" rel="noopener">the snapshot behind that hash</a> · <a class="mono" href="/data/inputs/${esc(t.evidence_hash)}.json.gz" target="_blank" rel="noopener">the inputs the hash was taken over</a><br>Two commands against those files: <span class="mono">gunzip -c ${esc(String(t.evidence_hash).slice(0, 8))}….json.gz | sha256sum</span> prints the hash above, and the snapshot's own sub-scores and weights recompute to the number on this card. Nothing here needs a wallet or a login.<br>Rule set <span class="mono">${esc(ruleSetLabel(
    t.rule_set_version
  ))}</span> · fee table <span class="mono">${esc(t.fee_table_version)}</span> · fetched <span class="mono">${esc(t.fetched_at)}</span></div>
<div class="note">Explorer: <a class="mono" href="${explorerAddress(
    NETWORK.program
  )}" target="_blank" rel="noopener">program ${NETWORK.program.slice(0, 10)}…</a> · no wallet needed to read this page.</div>
<div class="note">For machines: <a class="mono" href="/verdict/${esc(t.mint)}">/verdict/${esc(t.mint.slice(0, 7))}…</a> (JSON, the record this build read) · <a class="mono" href="/badge/${esc(t.mint)}.svg">badge SVG</a>. The JSON is a build snapshot; this page re-reads devnet when it opens.</div>
<div class="disclaimer">${DISCLAIMER}</div>`;
}
