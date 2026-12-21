// One place for the things every surface must say the same way.
// The disclaimer sentence lives here and nowhere else. Grep for it: one file.
//
// Anything DOM-shaped is forbidden in this file: the Cloudflare Worker imports it
// too, so it has to run in a worker as well as in a browser.

import { ROOM_SIZE, VERDICT_SIZE, PRE_REDEPLOY_SIZES } from "./decoders.generated.js";

/** The only wording of the disclaimer that may exist in this build. */
export const DISCLAIMER =
  "This is a player's assessment from public data, not a finding of fact.";

/** One network constant. Nothing in this build points anywhere else. */
export const NETWORK = {
  name: "devnet",
  cluster: "devnet",
  // Same-origin: every read and write goes through this site's worker (/api/rpc), which forwards
  // to the public devnet endpoint. The browser never talks to the public endpoint itself, so a
  // throttled shared IP no longer turns into "the room could not be read".
  // In the browser: same origin, so every read and write goes through this site's worker (/api/rpc)
  // and the public endpoint is never contacted from a visitor's IP. Under node (the build scripts
  // read devnet to prerender) a relative URL cannot be fetched, so the build keeps the public one.
  rpc:
    typeof window === "undefined"
      ? "https://api.devnet.solana.com"
      : location.origin + "/api/rpc",
  explorer: "https://explorer.solana.com",
  program: "Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni",
  label: "devnet",
};

export const explorerAddress = (address) =>
  `${NETWORK.explorer}/address/${address}?cluster=${NETWORK.cluster}`;

/**
 * Account sizes, read from the generated decoder rather than repeated here: the field list in
 * docs/account-fields.json is the one place a size is decided, and a second copy of 518 or 228 in
 * this file could only ever drift from it.
 */
export const ACCOUNT = {
  verdictSize: VERDICT_SIZE,
  roomSize: ROOM_SIZE,
  preRedeploySizes: PRE_REDEPLOY_SIZES,
  scoreTenthsMax: 1000,
};

/**
 * The stored score is a u16 in tenths where 0 means "unavailable at open".
 * A real 0.0 cannot be represented, so nothing in this build prints 0.0 for it.
 */
export const UNAVAILABLE_SENTINELS = [0, 0xffff];

export function scoreAtOpen(stored) {
  if (stored === null || stored === undefined) return { value: null, reason: "no account read" };
  if (stored === 0) return { value: null, reason: "unavailable at open (0 sentinel)" };
  if (stored === 0xffff) return { value: null, reason: "unavailable at open (0xFFFF sentinel)" };
  if (!Number.isInteger(stored) || stored < 0 || stored > ACCOUNT.scoreTenthsMax)
    return { value: null, reason: `invalid score stored: ${stored}` };
  return { value: stored / 10, reason: null };
}

export function scoreAtOpenLabel(stored) {
  const s = scoreAtOpen(stored);
  return s.value === null ? s.reason : s.value.toFixed(1);
}

/**
 * One staleness clock. A payload older than this is stale. Every surface that
 * prints a payload number prints its age beside the number and marks it stale once it
 * passes this limit: the room card, the verdict screen, the token page and the ledger.
 */
// A payload is called stale once it is older than the build cadence plus a buffer, not once it
// is ten minutes old. The build runs every two hours, so the window is 135 minutes: one full
// cycle plus a quarter, which lets a single missed cycle pass without a page claiming stale and
// still catches a payload that has really gone two cycles without a refresh. The age line
// itself is unchanged; only the word is.
export const STALE_MS = 135 * 60 * 1000;

export function ageOf(fetchedAt, now = Date.now()) {
  const t = Date.parse(fetchedAt);
  if (Number.isNaN(t)) return { ms: null, stale: true, label: "fetch time unreadable" };
  const ms = now - t;
  const stale = ms > STALE_MS;
  const mins = Math.round(ms / 60000);
  const label = ms < 0 ? "fetch time in the future" : stale ? `stale · ${mins} min old` : `${mins} min old`;
  return { ms, stale, label };
}

/** The one line every surface prints next to a payload number, so none of them
    shows a number as if it were current when it is not. */
export function ageLine(fetchedAt, now = Date.now()) {
  const a = ageOf(fetchedAt, now);
  return { ...a, text: a.stale ? a.label.toUpperCase() : a.label };
}

/**
 * One selection rule for "the verdict for this mint".
 * Newest closed record wins; a room with no verdict is never treated as a verdict;
 * a practice record never outranks a live one at the same instant.
 */
export function selectVerdict(verdicts, mint) {
  const mine = (verdicts || []).filter((v) => v && v.mint === mint && v.kind === "verdict");
  if (!mine.length) return { state: "no_verdict", verdict: null, considered: 0 };
  const ranked = mine.slice().sort((a, b) => {
    if (b.closed_at !== a.closed_at) return b.closed_at - a.closed_at;
    const rank = (x) => (x.mode === 0 ? 1 : 0);
    return rank(b) - rank(a);
  });
  return { state: "ok", verdict: ranked[0], considered: mine.length };
}

/**
 * Upstream budget. One counter per mint, so a burst on one mint costs one
 * upstream call and a burst across mints cannot quietly spend the day's quota.
 * The named failure is `budget_exhausted`, never a silent empty answer.
 */
export function makeBudget({ perMint = 1, total = 40, windowMs = 60_000 } = {}) {
  const perMintCount = new Map();
  let spent = 0;
  let windowStart = Date.now();
  const roll = () => {
    if (Date.now() - windowStart > windowMs) {
      perMintCount.clear();
      spent = 0;
      windowStart = Date.now();
    }
  };
  return {
    take(mint) {
      roll();
      if (spent >= total) return { ok: false, error: "budget_exhausted", scope: "total" };
      const used = perMintCount.get(mint) || 0;
      if (used >= perMint) return { ok: false, error: "budget_exhausted", scope: "mint" };
      perMintCount.set(mint, used + 1);
      spent += 1;
      return { ok: true };
    },
    snapshot() {
      roll();
      return { spent, total, windowMs, mints: perMintCount.size };
    },
  };
}

/** Cache-busting parameters are refused by name rather than ignored. */
export const CACHE_BUST_PARAMS = ["_", "cb", "cachebust", "cache_bust", "nocache", "t", "ts"];

export function hasCacheBust(url) {
  try {
    const u = new URL(url);
    return CACHE_BUST_PARAMS.find((p) => u.searchParams.has(p)) || null;
  } catch {
    return null;
  }
}

/** Escaping for anything interpolated into SVG or HTML text. */
export const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/* Rule set label. Two different facts used to be printed as one label ("v1.8"), a string that
   appears in no file and no account: the rule set a payload was computed under, and the version
   byte a verdict account stores. They are printed as what they are now. The payload's own string
   is the label, printed as it stands, so the card, the pages and the data file name one rule set
   the same way; a version byte is called a byte. */
export function ruleSetLabel(version) {
  if (version === undefined || version === null || version === "") return "not stated in this build";
  const s = String(version).trim();
  if (/^spec-/i.test(s)) return s;
  if (/^v?\d+\.\d+/.test(s)) return s;
  if (/^\d+$/.test(s)) return "program version byte " + s;
  return s;
}

/* One renderer for the four component rows, so the card in the browser and the
   prerendered /check page print exactly the same numbers. A component that has
   data always prints its value to two decimals, including 0.00; only a null
   component prints the word "empty". */
export const COMPONENTS = [
  ["depth", "0.50", "exit depth"],
  ["conc", "0.25", "holder concentration"],
  ["auth", "0.15", "mint authority"],
  ["flow", "0.10", "sell pressure, 1h"],
];

export function subRows(sub = {}) {
  return COMPONENTS.map(([k, w, label]) => {
    const v = sub[k];
    const shown = v === null || v === undefined ? "empty" : Number(v).toFixed(2);
    const pct = v === null || v === undefined ? 0 : Math.max(0, Math.min(1, Number(v))) * 100;
    return `<div class="kv" data-component="${k}"><span>${k} · w ${w} · ${label}</span><span class="cval">${shown}</span></div>
      <div class="sbar"><i style="width:${pct}%"></i></div>`;
  }).join("");
}

export function emptyComponents(sub = {}) {
  return COMPONENTS.filter(([k]) => sub[k] === null || sub[k] === undefined).map(([k]) => k);
}

/**
 * One dated line for a failed read, in place of a spinner or a blank field. The date is the
 * moment the read failed, so a reader can tell a live failure from a build-time snapshot.
 * The upstream message is kept, but behind a disclosure and escaped, never printed raw.
 */
export function failLine(what, detail) {
  const at = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
  const d = detail === undefined || detail === null || detail === "" ? "" : String(detail);
  return `<div class="rechead">${esc(what)} could not be read at ${esc(at)}</div>
    <div class="note">Nothing is shown here rather than a remembered number.${d ? `<details class="fineprint"><summary>What the read said</summary><div class="fpbody"><div class="fpline"><span class="mono">${esc(d)}</span></div></div></details>` : ""}</div>`;
}
