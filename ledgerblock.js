// The ledger rows: the payload scores this build computed, ranked by fragility.
//
// These are not verdicts. A verdict is what a closed room wrote to chain, and it is
// printed on /check/<mint> and on the room page. The same functions render these rows
// in the browser and write them into the prerendered /ledger page, so the two cannot
// drift, and every row prints the age of the payload behind its number.
//
// A score is only comparable with another score computed under the same rule set. The
// payload this build serves carries the rule set it was computed under, so a row whose
// version is not the newest one in the payload is printed apart, badged, and never sorted
// against the rows above it. Nothing here re-scores anything: it labels what is stored.
import { esc, ageLine } from "./foundation.js";

const symOf = (t) => esc((t.symbol || t.coingecko_id || t.mint.slice(0, 6)).toUpperCase());
const versionOf = (t) => (t && t.rule_set_version ? String(t.rule_set_version) : "unversioned");

/** The rule set the newest payload in this list was computed under, or null. */
export function newestRuleSet(tokens = []) {
  const dated = tokens.filter((t) => t && t.fetched_at);
  if (!dated.length) return null;
  const newest = dated.slice().sort((a, b) => new Date(b.fetched_at) - new Date(a.fetched_at))[0];
  return versionOf(newest);
}

export const LEDGER_NOTE =
  "A partial score keeps its number and its empty components. It is never sorted against a full score. A score computed under an older rule set is printed apart, with the version it was computed under, and is never ranked against the rows above it.";

const metaLine = (t, color, staticAge) => {
  const age = ageLine(t.fetched_at);
  const text = staticAge ? `age at build: ${age.text}` : age.text;
  return `<div class="mono" style="font-size:10.5px;color:${color}">${esc(t.fetched_at)} · <span class="age" data-ts="${esc(t.fetched_at)}">${esc(text)}</span> · ${esc(versionOf(t))}</div>`;
};

/* The stale badge is decided when the row is rendered, but a payload keeps ageing after
   that, so the badge carries the timestamp and app.js shows or hides it at read time. */
const badges = (t) => ` <span class="badge nodraw age-badge" data-ts="${esc(t.fetched_at)}" style="display:none">stale payload</span>`;

export function ledgerFullRows(tokens = [], opts = {}) {
  const full = tokens.filter((t) => !t.partial && t.fragility !== null);
  if (!full.length) {
    return `<div class="row"><div class="rk">—</div><div><div class="tk">none this build</div><div class="mono" style="font-size:10.5px;color:#9A9385">no full payload score was computed</div></div><div class="sc">—</div></div>`;
  }
  const current = newestRuleSet(tokens);
  const now = full.filter((t) => versionOf(t) === current).sort((a, b) => b.fragility - a.fragility);
  const legacy = full.filter((t) => versionOf(t) !== current).sort((a, b) => b.fragility - a.fragility);

  const prevCell = (t) => {
    const p = previousEntry(opts.history, t.mint, t.fetched_at);
    if (!p) return `<div class="prev" title="no earlier payload archived for this mint"><span class="plabel">previous</span>first</div>`;
    const v = p.fragility === null || p.fragility === undefined ? "n/a" : Number(p.fragility).toFixed(1);
    return `<div class="prev" title="${esc(`${p.fetched_at} · ${p.rule_set_version || "unversioned"}`)}"><span class="plabel">previous</span>${esc(v)}</div>`;
  };

  const ranked = now
    .map((t, i) => {
      const age = ageLine(t.fetched_at);
      return `<div class="row lrow"><div class="rk">${String(i + 1).padStart(2, "0")}</div>
      <div><div class="tk"><a href="/check/${esc(t.mint)}">${symOf(t)}</a>${badges(t)}</div>${metaLine(t, age.stale ? "var(--caution)" : "#9A9385", opts.staticAge)}</div>
      ${prevCell(t)}
      <div class="sc"><span class="plabel">now</span>${t.fragility.toFixed(1)}</div></div>`;
    })
    .join("");

  // Legacy rows keep their number and their rule set, and are not given a rank: a score
  // computed under a different rule set is not the same measurement as the ones above it.
  const older = legacy.length
    ? `<div class="rg"><span>Legacy rule set</span><span>not ranked with the rows above</span></div>` +
      legacy
        .map(
          (t, i) => `<div class="row lrow"><div class="rk">L${i + 1}</div>
      <div><div class="tk">${symOf(t)} <span class="badge nodraw">legacy rule set</span>${badges(t)}</div>${metaLine(t, "var(--caution)", opts.staticAge)}</div>
      ${prevCell(t)}
      <div class="sc">${t.fragility.toFixed(1)}</div></div>`
        )
        .join("")
    : "";

  return ranked + older;
}

export function ledgerPartialRows(tokens = [], opts = {}) {
  const partial = tokens.filter((t) => t.partial);
  if (!partial.length) {
    return `<div class="row"><div class="rk">—</div><div><div class="tk">none this window</div><div class="mono" style="font-size:10.5px;color:#9A9385">every score computed here is full</div></div><div class="sc">—</div></div>`;
  }
  return partial
    .map((t, i) => {
      const age = ageLine(t.fetched_at);
      return `<div class="row"><div class="rk">P${i + 1}</div>
      <div><div class="tk">${symOf(t)}${badges(t)}</div>
      <div class="mono" style="font-size:10.5px;color:var(--caution)">${t.fragility === null ? "no score" : t.fragility.toFixed(1)} · empty: ${esc((t.missing || []).join(", "))} · <span class="age" data-ts="${esc(t.fetched_at)}">${esc(opts.staticAge ? "age at build: " + age.text : age.text)}</span> · ${esc(versionOf(t))}</div></div>
      <div class="sc">${t.fragility === null ? "—" : t.fragility.toFixed(1)}</div></div>`;
    })
    .join("");
}

/* ---------------------------------------------------------------------------
   Payload history (item 11). The archive keeps every payload the build has ever
   served, hash-addressed, and data/payloads/index.json lists them with the mint,
   the fetch time, the fragility and the rule set that produced it. The page shows
   the newest HISTORY_N of them per mint and always prints the rule set of each,
   because two numbers computed under different rule sets are not the same measure.
--------------------------------------------------------------------------- */
export const HISTORY_N = 5;
export const HISTORY_NOTE = `The newest ${HISTORY_N} payloads this build keeps for this mint, newest first, each addressed by its evidence hash under /data/payloads/. A number computed under an older rule set is labelled with that rule set and is not comparable with the one on the card above it.`;

/** mint -> newest-first entries, capped at HISTORY_N. */
export function historyMap(indexRows = []) {
  const byMint = new Map();
  for (const r of indexRows || []) {
    if (!r || !r.mint || !r.fetched_at) continue;
    if (!byMint.has(r.mint)) byMint.set(r.mint, []);
    byMint.get(r.mint).push(r);
  }
  const out = {};
  for (const [mint, list] of byMint) {
    out[mint] = list
      .slice()
      .sort((a, b) => new Date(b.fetched_at) - new Date(a.fetched_at))
      .slice(0, HISTORY_N);
  }
  return out;
}

/** The newest archived payload for this mint that is older than the one on the card. */
export function previousEntry(history, mint, fetchedAt) {
  const list = (history && history[mint]) || [];
  const t = fetchedAt ? new Date(fetchedAt).getTime() : null;
  for (const e of list) {
    const at = new Date(e.fetched_at).getTime();
    if (t === null || at < t) return e;
  }
  return null;
}

export function historyTableHTML(mint, entries = [], current = null) {
  const now = typeof current === "number" ? current : null;
  const rows = entries
    .map((e) => {
      const has = e.fragility !== null && e.fragility !== undefined;
      const frag = has ? Number(e.fragility).toFixed(1) : "no score";
      const delta = has && now !== null ? Number(e.fragility) - now : null;
      const vs = delta === null ? "&nbsp;" : delta === 0 ? "same" : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}`;
      return `<tr><td class="mono">${esc(e.fetched_at)}</td><td class="mono">${esc(frag)}</td><td class="mono">${esc(
        vs
      )}</td><td class="mono">${esc(e.rule_set_version || "unversioned")}</td><td class="mono"><a href="/data/payloads/${esc(
        e.evidence_hash
      )}.json" target="_blank" rel="noopener">${esc(String(e.evidence_hash).slice(0, 10))}…</a></td></tr>`;
    })
    .join("");
  const body = rows || `<tr><td colspan="5">no archived payload for this mint in this build</td></tr>`;
  return `<div class="h2" style="margin-top:18px">Payload history<span>newest ${HISTORY_N} kept, compared with the number on the card</span></div>
<table class="sourcetable"><thead><tr><th>fetched</th><th>fragility</th><th>vs now</th><th>rule set</th><th>snapshot</th></tr></thead><tbody>${body}</tbody></table>
<div class="note">${esc(HISTORY_NOTE)}</div>`;
}
