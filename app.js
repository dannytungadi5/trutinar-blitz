import { FAIRNESS, fairnessLine } from "./fairness.js";
import * as wallet from "./wallet.js";
import { phaseFromStatus, phasePanel } from "./roundpanel.js";
import { COLLECTION_MINT } from "./mintasset.js";
import {
  fetchAccount,
  accountFromBase64,
  loadRoomsAndVerdicts,
  signalTagFor,
  MODE_NAMES,
  STATE_NAMES,
  VOTE_NAMES,
  scoreLabel,
} from "./record.js";
import { ROOM_FIELDS, VERDICT_FIELDS } from "./decoders.generated.js";
import { recordBlock, emptyBlock, hasRecord, windowText } from "./recordblock.js";
import { ledgerFullRows, ledgerPartialRows, LEDGER_NOTE, historyMap } from "./ledgerblock.js";
import { archiveNote, archiveStatus, recomputeNote, coingeckoPanel } from "./evidence.js";
import { outcomeLineHTML, placeholderHashPrefix } from "./outcomes.js";
import {
  DISCLAIMER,
  NETWORK,
  explorerAddress as EXPLORER,
  scoreAtOpen,
  selectVerdict,
  ageOf,
  ageLine,
  ruleSetLabel,
  subRows,
  emptyComponents,
  esc,
  failLine,
} from "./foundation.js";

// The faucet writes a memo on chain. A person has to be told what becomes public before the
// request goes out, so this one string is used by every path that asks for a drip, and the
// request waits a beat after it is shown. Same words on the play path and on the write path.
const DRIP_NOTICE = "The site's faucet writes one public memo with that transfer: a hash derived from the network address this request comes from, the amount, and this wallet. The hash is not reversible and names no person, but it is on devnet and stays as long as devnet does, which is how the per-address and per-network limits are counted.";

const PROGRAM = NETWORK.program;

/* Both seats in a public room are people. An earlier build had the second seat taken by an
   automated clerk; that clerk is not part of this build, nothing here takes a seat on its own, and
   no page may say a seat is automated. The room account is the whole truth: two player keys, two
   votes, and nobody else. */
/* Is this room over? The program's state byte says so from 2 up, and the window says so once its
   sixty seconds plus the grace have passed. For a room nobody closed those two disagree: the state
   still reads LIVE while the clock says the round is finished. Every surface asks this one question
   so the docket, the room page and the player page cannot contradict each other. */
const roomEnd = (r) => Number((r && (r.window_end !== undefined ? r.window_end : r.windowEnd)) || 0);
const roomIsOver = (r) => {
  if (!r) return false;
  const end = roomEnd(r);
  return Number(r.state) >= 2 || (end > 0 && end + 5 < Math.floor(Date.now() / 1000));
};

const votesCast = (r) => (Array.isArray(r && r.seats) ? r.seats : []).filter((x) => x && (x.verdict === 1 || x.verdict === 2)).length;
/* A closed room is not one state. A window can close with no seat voting, or with votes cast and
   no record written because the seated wallet never sent it. Those read differently to a person
   checking the docket, so the label counts the votes instead of saying "no ruling" for both. */
const closedWord = (r) => {
  const v = votesCast(r);
  return v ? `closed \u00b7 ${v} vote${v === 1 ? "" : "s"}` : "closed \u00b7 no votes";
};

const seatComposition = (seats) => {
  const list = Array.isArray(seats) ? seats : [];
  return `${list.length} human${list.length === 1 ? "" : "s"}`;
};

/* Every byte label on a page is read from the same field table the decoder uses, so a
   label can never point a reader at the wrong byte. */
const roomByte = (name) => {
  const f = ROOM_FIELDS.find((x) => x.name === name);
  return f ? `room account, byte ${f.offset}` : `room account, ${name}`;
};
const roomBytes = (from, to) => {
  const a = ROOM_FIELDS.find((x) => x.name === from);
  const b = ROOM_FIELDS.find((x) => x.name === to);
  if (!a || !b) return `room account, ${from} to ${to}`;
  return `room account, bytes ${a.offset}\u2013${b.offset + b.size - 1}`;
};
const verdictByte = (name) => {
  const f = VERDICT_FIELDS.find((x) => x.name === name);
  return f ? `verdict account, byte ${f.offset}` : `verdict account, ${name}`;
};

const state = {
  tokens: [],
  // The 24 hour outcome record the build measured, one entry per closed room.
  outcomes: [],
  index: 0,
  room: { seats: 2, simulated: 0, mode: "solo", drawNonce: 0 },
  // Set when the visitor is in the hour's public round rather than a solo room.
  shared: null,
  // The frozen case list, so the case for an hour cannot depend on a rebuild.
  cases: null,
  windowSeconds: 60,
  endsAt: null,
  timerHandle: null,
  locked: false,
};

const $ = (id) => document.getElementById(id);
const usd = (n) =>
  n === null || n === undefined ? "data not available" : "$" + Math.round(n).toLocaleString("en-US");
const price = (n) =>
  n === null || n === undefined
    ? "data not available"
    : n >= 1
    ? "$" + n.toLocaleString("en-US", { maximumFractionDigits: 4 })
    : "$" + Number(n).toPrecision(4);
const sym = (t) => (t.symbol || t.coingecko_id || t.mint.slice(0, 6)).toUpperCase();
const flagText = (f) =>
  ({
    single_holder_over_15pct: "single holder over 15%",
    fresh_pool: "pool under a day old",
    price_source_dexscreener: "price from dex only",
  }[f] || f.replace(/_/g, " "));
const kv = (label, value) => `<div class="kv"><span>${label}</span><span>${value}</span></div>`;

/* ── the five fields ─────────────────────────────────────── */
function renderFields(t) {
  const flow1h = t.flow_1h || { buys: 0, sells: 0 };
  const flow5m = t.flow_5m_context || { buys: 0, sells: 0 };
  const topPool = (t.pools || []).find((p) => p.reserve_usd) || null;
  const ageHours = topPool && topPool.age_hours != null ? topPool.age_hours : null;
  const ageText =
    ageHours === null ? "pool age not available" : ageHours < 24 ? `${ageHours.toFixed(1)} h old` : `${Math.round(ageHours / 24)} days old`;

  const authChip = t.sub.auth === null ? ["watch", "empty"] : t.sub.auth > 0 ? ["flag", "flag"] : ["clean", "clean"];
  const concChip = t.top10_holder_share === null ? ["watch", "empty"] : t.top10_holder_share > 0.4 ? ["flag", "flag"] : ["watch", "watch"];
  const poolChip = t.flags.includes("fresh_pool") ? ["watch", "watch"] : ["clean", "clean"];
  const flowChip = flow1h.reason ? ["watch", "empty"] : flow1h.sells > flow1h.buys * 1.2 ? ["flag", "flag"] : ["clean", "clean"];
  const priceChip = t.price_usd == null ? ["watch", "empty"] : ["clean", "clean"];

  const rows = [
    {
      n: "01",
      label: "Mint authority",
      value: t.sub.auth === null ? "Authority not verified" : t.sub.auth >= 0.6 ? "Mint authority still live" : "Mint authority revoked",
      mean:
        t.sub.auth === null
          ? "The authority check did not complete, so this field is empty rather than assumed safe."
          : t.sub.auth >= 0.6
          ? "Anyone holding the mint authority can print more supply. This is the first field the screen flags."
          : "No new supply can be printed by the deployer.",
      src: `rpc getParsedAccountInfo jsonParsed · ${t.fetched_at}`,
      chip: authChip,
    },
    {
      n: "02",
      label: "Holder concentration",
      value: t.top10_holder_share === null ? "Holder data unavailable" : `Top 10 wallets ${(t.top10_holder_share * 100).toFixed(1)}%`,
      mean:
        t.top10_holder_share === null
          ? "Holder counts could not be read, so concentration is empty and the score is partial."
          : "Pool accounts and burn addresses excluded. Concentration is what makes an exit thin.",
      src: `rugcheck topHolders / totalHolders · ${t.fetched_at}`,
      chip: concChip,
    },
    {
      n: "03",
      label: "Pool age & liquidity",
      value: `${ageText} · ${usd(t.exit_depth_usd)} to −30%`,
      mean:
        "The USD a seller must sell to move the price down 30 percent, summed over the top three pools. It is an upper bound: selling across pools reduces the impact.",
      src: `dexscreener liquidity / pairCreatedAt · ${t.fetched_at}`,
      chip: poolChip,
    },
    {
      n: "04",
      label: "Sell pressure",
      value: flow1h.reason === "no trades in 1h" ? "no trades in 1h" : flow1h.reason ? flow1h.reason : `${flow1h.sells} sells vs ${flow1h.buys} buys, 1h`,
      mean: `The score reads the one-hour window. The five-minute window is context only: ${flow5m.buys} buys / ${flow5m.sells} sells in 5m.`,
      src: `dexscreener txns.h1 (score) · txns.m5 (context) · ${t.fetched_at}`,
      chip: flowChip,
    },
    {
      n: "05",
      label: "Price & volume",
      value: t.price_usd == null ? "Price data unavailable" : `${price(t.price_usd)} · 24h vol ${usd(t.volume_24h_usd)}`,
      mean: `Market cap ${usd(t.market_cap_usd)}. Exit depth is ${t.depth_share === null ? "not available" : t.depth_share.toFixed(6)} of market cap, which is what the depth sub-score reads.`,
      src: `${t.price_source || "price source not recorded"} · ${t.price_as_of || t.fetched_at}`,
      chip: priceChip,
    },
  ];

  // CoinGecko attribution travels with the numbers it covers: price, 24h volume and
  // market cap all print in row 05, so the credit sits directly under that row rather
  // than in a separate corner of the page.
  const cgAttr =
    '<div class="cg-attr"><a href="https://www.coingecko.com" target="_blank" rel="noopener" title="CoinGecko"><img src="/img/coingecko-logo.svg" alt="CoinGecko" height="16" width="96"></a><span>Price data provided by CoinGecko</span></div>';

  return rows
    .map(
      (r) => `<div class="f"><div class="n">${r.n}</div><div><div class="l">${esc(r.label)}</div><div class="v">${esc(r.value)}</div></div></div>`
    )
    .join("") + cgAttr;
}

function renderFragility(t) {
  const partial = t.partial;
  const age = ageLine(t.fetched_at);
  $("frag-value").textContent = t.fragility === null ? "n/a" : t.fragility.toFixed(1);
  $("frag-value").className = "big" + (partial ? " partial" : "") + (age.stale ? " stale" : "");
  $("frag-caption").textContent = (partial ? "partial · not ranked" : "at snapshot time") + ` · ${age.text}`;
  $("frag-status").textContent = partial
    ? `PARTIAL. Empty: ${t.missing.join(", ")}. ${t.missing_reasons.join("; ")}`
    : "All four components present.";

  $("subs").innerHTML = subRows(t.sub);
  $("weights-note").textContent = "Fixed weights, never renormalised. An empty component makes the score partial instead of quietly lowering it.";
  $("score-window").textContent = "Score reads the one-hour flow window (txns.h1). The five-minute window is context on the card only.";
  $("rule-set").textContent = ruleSetLabel(t.rule_set_version);
  $("fee-table").textContent = t.fee_table_version;
  $("fetched").textContent = `${t.fetched_at} · ${age.text}`;
  $("hash").textContent = t.evidence_hash.slice(0, 14) + "…";
}

/* ── home flow (three steps) ────────────────────────────── */
let homeStep = 1;
function isHomeFlow() {
  const p = location.pathname.replace(/\/+$/, "");
  return p === "" || p === "/";
}
function homeSet(n) {
  homeStep = n;
  document.body.dataset.step = String(n);
  // Every path that opens a round comes through here, so this is where the solo screen drops its
  // countdown: a solo round has no window on chain, so it shows no clock at all.
  paintClockVisibility();
  for (const k of [1, 2, 3]) {
    const el = $("step" + k);
    if (el) el.classList.toggle("hidden", k !== n);
  }
  if (n === 3) window.scrollTo({ top: 0, behavior: "instant" });
  // A phone arriving from the link at the bottom of the home page opened the round with the clock
  // above the top of the viewport. Opening a round brings the clock and its note into view.
  if (n === 2) {
    state.clockReleased = false;
    const anchor = $("instr") || $("clock-big");
    if (anchor && anchor.scrollIntoView) anchor.scrollIntoView({ block: "center", behavior: "instant" });
  }
}
/* the devnet write, signed in this browser */
let writeStarted = false;
/* Set only by a record write the page could not settle. While it is set, the chain is asked what
   happened to that attempt before any second signature is requested. */
let unresolvedRecord = null;
/* The write panel's status line used to be the round's raw trace ("round + 226 ms · wallet: asked
   to sign"). That is a build log, not a state a player can act on. These are the states a person
   needs: asking which account, waiting for approval (which is where a locked extension shows
   nothing), sent, on chain, and failed with the wallet's own reason. */
function walletStepText(t) {
  const s = String(t || "");
  if (/wallet: asking for its public key/.test(s)) return "Asking your wallet which account to use.";
  if (/wallet: asked to sign/.test(s)) return "Waiting for your wallet to approve this transaction. If the extension is locked, unlock it: nothing is sent until you approve.";
  if (/wallet: signature returned/.test(s)) return "Approved. Sending it to devnet.";
  if (/cluster: transaction sent/.test(s)) return "Sent to devnet. Waiting for the chain to confirm it.";
  if (/confirmation: confirmed|the chain has it/.test(s)) return "On chain.";
  if (/confirmation: waiting/.test(s)) return "Sent. Waiting for the chain to confirm it.";
  if (/confirmation: the wait threw/.test(s)) return "The confirmation did not answer, so this page is asking the chain directly.";
  return s;
}
function setWriteStatus(text, cls) {
  const el = $("h-wstatus");
  if (!el) return;
  el.textContent = text;
  el.className = cls || "";
}
function setWriteMsg(html) {
  const el = $("h-wmsg");
  if (el) el.innerHTML = html;
}
/* Public rounds happen on the hour. The case is fixed for each round, so everyone who
   opens this page in the same hour plays the same case; the seat is the only thing a
   visitor has to bring. This is the appointment line, and it says exactly that. */
/* When the numbers behind every case were taken. The token cards already carry a "payload stale"
   badge per card; this line says the same thing once, at the top, with the date, so nobody has to
   infer the age of the data from a badge they may not scroll to. A market-themed product that
   shows nine-day-old prices without saying so is the worst thing on the page. */
function paintSnapshotLine() {
  const el = $("h-snapshot");
  if (!el || !state.tokens || !state.tokens.length) return;
  const stamps = state.tokens.map((t) => t && t.fetched_at).filter(Boolean).map((x) => new Date(x)).filter((d) => !isNaN(d));
  if (!stamps.length) { el.textContent = "The five facts behind each case are read from public sources; this build does not carry a timestamp for them."; return; }
  const newest = new Date(Math.max(...stamps.map((d) => d.getTime())));
  const minutes = Math.floor((Date.now() - newest.getTime()) / 60000);
  const ageText = minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"} old` : `${Math.floor(minutes / 60)} hours ${minutes % 60} minutes old`;
  const iso = newest.toISOString().slice(0, 16).replace("T", " ");
  el.innerHTML = `<strong>Snapshot: ${iso} UTC</strong>, ${ageText}. Every fragility score on this page is computed from that snapshot, and a card whose data is older than this build's freshness rule says so on the card. A record stores the hash of the inputs it scored, so a record is checkable against the snapshot it was written from whatever today's numbers are.`;
}

function paintRoundLine() {
  const el = $("round-when");
  if (!el) return;
  if (!paintRoundLine.timer) paintRoundLine.timer = setInterval(() => { paintRoundLine(); paintJoinLabel(); followHour(); }, 1000);
  if (!state.tokens || !state.tokens.length) return;
  const hour = 3600000;
  const now = Date.now();
  const bucket = Math.floor(now / hour);
  const nextAt = (bucket + 1) * hour;
  const left = Math.max(0, nextAt - now);
  const mm = Math.floor(left / 60000);
  const ss = Math.floor((left % 60000) / 1000);
  // Two different facts get two different lines. The room a click joins right now plays
  // THIS hour's case; the countdown line is the NEXT public round and names its own case.
  // Printing only the next case next to the CTA told a player Orca while the round they
  // entered played JTO.
  const t = caseTokenForHour(nextAt);
  const at = new Date(nextAt);
  const hh = String(at.getHours()).padStart(2, "0");
  // In the last five minutes "the room you join now" is worth timing: a public room opened
  // now inherits the remains of this hour's window. One sentence, only when it matters. The
  // next round is not named here: the line under this one already carries it, and two
  // adjacent lines naming the same hour reads like the page is repeating itself.
  const leftTxt = mm > 0 ? `${mm}m ${String(ss).padStart(2, "0")}s` : `${ss}s`;
  const closing = left < 5 * 60000
    ? ` This hour ends in ${leftTxt}, so a public room opened now gets what is left of it.`
    : "";
  const hereEl = $("case-now");
  const here = caseTokenForHour(now);
  if (hereEl && (hourRoomState === "checking" || hourRoomState === "unknown")) {
    hereEl.innerHTML = hourRoomState === "checking"
      ? "Reading this hour's room from devnet before naming a room to join."
      : "This hour's room could not be read from devnet, so this page will not say it can be joined. The practice round in this browser still runs.";
    return;
  }
  // paintKickerRoom writes the finished sentence for an hour whose room is past, and this line
  // runs on a one-second tick: without this guard it overwrote that sentence with "the room you
  // join now" a second later, so the page contradicted itself. Same guard paintJoinLabel uses.
  if (hereEl && hourRoomOver !== bucket && hourRoomState !== "checking" && hourRoomState !== "unknown") {
    hereEl.innerHTML = (here
      ? `This round's case is <strong>${esc(here.symbol || String(here.mint).slice(0, 4))}</strong> (hour ${bucket} mod ${state.cases.length}): the room you join now.`
      : `This hour's case has no payload in this build, so a round now is a solo practice room.`) + closing;
  }
  const waiting = wallet && wallet.confirmedAddress() ? heldSeat : null;
  const seatLine = waiting && waiting.roomId
    ? `<span class="waitseat"><a href="/room/${esc(waiting.mint)}/${esc(String(waiting.roomId))}">You already hold a seat in the ${hourLabel(waiting.roomId)} round &middot; open that round</a><span>It starts when the other seat is taken.${heldSeatVerified ? " This page checked devnet before printing this, and your seat is there now." : ""}</span></span>`
    : "";
  if (!t) {
    // No payload for this hour's frozen case in this build. Say that rather than name a
    // case the round cannot use.
    el.innerHTML = `<strong>Next public round ${hh}:00 your local time</strong> · in ${mm}m ${String(ss).padStart(2, "0")}s · that hour's case has no payload in this build, so a round then is a solo practice room.${seatLine}`;
    return;
  }
  const name = t.symbol || String(t.mint).slice(0, 4);
  el.innerHTML = `<strong>Next public round ${hh}:00 your local time</strong> · in ${mm}m ${String(ss).padStart(2, "0")}s · its case is ${esc(name)} (hour ${Math.floor(nextAt / hour)} mod ${state.cases.length}). Public rounds start on the hour because a public record needs a second seat. The hour is the only thing two players share: nothing here notifies you when the other seat is taken.${seatLine}`;
}

/* The call to action always says which step the visitor is on, and the page never
   opens a round without a connected wallet:
     1 not connected  -> "Connect your wallet", the wallet note directly above it
     2 connecting     -> disabled, "Connecting…", capped at 20 seconds
     3 connected      -> "Start your record"
     4 failed/timeout -> back to "Connect your wallet", an inline error that names the
                         wallet and repeats its own message, and the button is the retry
   The header carries a small wallet state for someone already connected. */
let ctaState = "idle";
function shortAddr(a) {
  return a ? `${a.slice(0, 4)}\u2026${a.slice(-4)}` : "";
}
function setCta(next, why) {
  ctaState = next;
  const btn = $("go1");
  const lab = $("go1-label");
  const pre = $("h-pre");
  const gp0 = $("go-public");
  if (gp0 && next !== "connected") gp0.style.display = "none";
  if (next === "connecting") {
    if (btn) btn.disabled = true;
    if (lab) lab.textContent = "Connecting\u2026";
  } else if (next === "connected") {
    if (btn) btn.disabled = false;
    if (lab) lab.textContent = "Practice alone \u00b7 writes now";
    const gp = $("go-public");
    if (gp) gp.style.display = "inline-block";
  } else {
    if (btn) btn.disabled = false;
    if (lab) lab.textContent = "Connect your wallet";
  }
  if (pre) {
    pre.classList.toggle("ctaerr", next === "failed");
    if (next === "failed") {
      // The wallet's own message, then one instruction. The wallet line can already say
      // nothing was signed, so that sentence is only added when it is not there yet.
      const base = why || "The wallet did not connect.";
      const signed = /nothing was signed/i.test(base) ? "" : " Nothing was signed and nothing was recorded.";
      // One instruction, never two: some wallet messages already say what to do
      // ("switch Phantom to devnet, then start the round"), so the retry sentence is
      // only added when the message leaves the next step unsaid. The button above is
      // the retry either way.
      const tells = /(press |switch .*to devnet|then start the round|open [A-Z])/i.test(base);
      const sup0 = wallet.support();
      // Telling a browser with no wallet in it to press Connect again is circular: the next step
      // is in the browser, not on the button.
      const retry = !sup0.name
        ? ` No Solana wallet is installed in this browser. Install ${installLinks()}, set it to devnet, then reload this page.`
        : tells
          ? ""
          : " Set it to devnet, then press <strong>Connect your wallet</strong> again.";
      // A wallet that will not connect is exactly who the two links below are for: the round is
      // playable here with nothing written to devnet, and /replay/ shows a real round being written.
      pre.innerHTML = `${base}${signed}${retry}<span class="noteline"><a href="#" id="h-nowallet" class="note" style="text-decoration:underline">Play this round anyway, nothing written to devnet</a></span><span class="noteline"><a href="/replay/" class="note" style="text-decoration:underline">watch a real round being written, step by step</a></span>`;
      const nw = $("h-nowallet");
      if (nw) nw.onclick = (ev) => { ev.preventDefault(); state.roomId = Date.now(); homeSet(2); startTimer(); };
    }
  }
  paintWalletState();
}

function paintWalletState() {
  const st = $("wstat");
  const addr = wallet.connectedAddress();
  // The practice door is shown while there is no wallet to play with, and hidden once one is
  // connected: with a wallet the connect flow already offers the practice record by name.
  const gp = $("go-practice");
  if (gp) gp.classList.toggle("hidden", !!addr);
  const sup = wallet.support();
  if (!st) return;
  // An address the provider exposes before this page connects is shown, but not as
  // "connected": the word is kept for a connect that actually resolved.
  const seen = wallet.confirmedAddress();
  st.textContent = addr
    ? `${shortAddr(addr)} ${seen ? "connected" : "detected"}`
    : !sup.name
      ? "no wallet connected"
      : sup.ok
        ? "wallet not connected"
        : "wallet cannot sign on devnet";
  // Fire and forget: the balance is a separate read and the header must not wait on it.
  paintFunding();
}

/* The drip, in front of the player instead of behind the write. A fresh devnet wallet has no SOL,
   and a record costs about 0.0136 SOL plus fees, so without this the first thing a new player meets
   is a refusal at the moment they press the ruling. The figure below is the wallet module's own
   constant, so the sentence and the balance check cannot drift apart. */
const FUND_FLOOR_LAMPORTS = 20_000_000; // 0.02 SOL: above one record's cost, below two
async function paintFunding() {
  const st = $("wstat");
  if (!st || !st.parentNode) return;
  let box = $("wfund");
  if (!box) {
    box = document.createElement("div");
    box.id = "wfund";
    box.className = "note";
    box.style.marginTop = "6px";
    st.parentNode.insertBefore(box, st.nextSibling);
  }
  const who = wallet.connectedAddress();
  if (!who) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  let lamports = null;
  try { lamports = await wallet.balanceLamports(who); } catch (e) { lamports = null; }
  if (lamports === null) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  if (lamports >= FUND_FLOOR_LAMPORTS) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  const sol = (lamports / 1e9).toFixed(4);
  const cost = (wallet.ASSET_COST_LAMPORTS / 1e9).toFixed(4);
  box.classList.remove("hidden");
  box.innerHTML = `<strong>This wallet holds ${sol} devnet SOL.</strong> Writing a record costs about ${cost} SOL plus a fee, so it cannot write one yet. <a href="#" id="wfund-go">Ask this site for 0.03 devnet SOL</a>. The drip sends 0.03 SOL, once per address ever, and at most three addresses per network per day. It is devnet: nothing here is real money, and nothing is charged for playing. The transaction carries one public memo: a hash derived from the network address the request came from, the amount, and the wallet it paid. The hash is not reversible and names no person, but it is written to devnet and stays on chain as long as devnet does, which is how the per-network daily limit is counted.`;
  const go = $("wfund-go");
  if (go) go.onclick = async (ev) => {
    ev.preventDefault();
    go.textContent = "asking the drip\u2026";
    let j = null;
    try {
      j = await wallet.requestDrip(who);
    } catch (e) {
      box.innerHTML = `The drip could not be reached (${(e && e.message) || e}). Nothing was sent. You can also fund this address from any devnet faucet and reload.`;
      return;
    }
    if (j && j.ok) {
      box.innerHTML = `The drip sent 0.03 devnet SOL to <span class="mono">${shortAddr(who)}</span>. It lands in a few seconds; reload this page and the round will be able to write.`;
      setTimeout(paintFunding, 6000);
      return;
    }
    const why = String((j && j.error) || "unknown reason");
    if (/already took its drip/i.test(why)) {
      box.innerHTML = `This address already had its drip, and there is no second one for an address. Fund it from a devnet faucet instead: <a href="https://faucet.solana.com" target="_blank" rel="noopener">faucet.solana.com</a>.`;
    } else {
      box.innerHTML = `The drip did not send: ${why}. Nothing was charged. <a href="https://faucet.solana.com" target="_blank" rel="noopener">faucet.solana.com</a> sends devnet SOL too.`;
    }
  };
}

/* Connecting is one step on its own. It either succeeds, or it says what the wallet
   said and hands the button back, so nothing can sit on a spinner. */
async function connectOnly() {
  const sup = wallet.support();
  if (!sup.ok) return { ok: false, why: sup.why };
  const wrongChain = await wallet.networkProblem();
  if (wrongChain) return { ok: false, why: wrongChain };
  try {
    const who = await wallet.connect();
    return { ok: true, who };
  } catch (e) {
    const name = wallet.walletName() || "the wallet";
    const msg = String((e && e.message) || e || "");
    // The wallet's own message usually starts with its name ("Phantom did not answer
    // …"), so the prefix is only added when the name is not already there.
    const lead = msg.toLowerCase().startsWith(name.toLowerCase()) ? "" : `${name} did not connect: `;
    return { ok: false, why: `${lead}${msg}` };
  }
}

/* The wallet step comes before the round, not after it. Nobody should play sixty
   seconds and only then learn the call cannot be recorded. If there is no wallet,
   the round is still playable, but the page says so before it starts, and it is
   offered as a secondary link rather than as the normal way in. */
async function ensureWallet() {
  const pre = $("h-pre");
  const say = (html) => { if (pre) pre.innerHTML = html; };
  const playAnyway = (why) => {
    // Secondary by design: a small underlined line, never a button that looks like the
    // normal way in. The round is playable, but it is not the same thing as a record.
    // A visitor with no wallet can still see the mechanism work, honestly: a replay of a round
    // that already happened, labelled as one two wallets we hold played.
    say(`${why}<span class="noteline"><a href="#" id="h-nowallet" class="note" style="text-decoration:underline">Play anyway, nothing written to devnet</a></span><span class="noteline"><a href="/replay/" class="note" style="text-decoration:underline">watch a real round being written, step by step</a></span>`);
    const b = $("h-nowallet");
    if (b) b.onclick = (ev) => { ev.preventDefault(); state.roomId = Date.now(); homeSet(2); startTimer(); };
  };
  // Before the round, not after the ruling: whether the wallet in this browser can
  // sign a devnet record at all. A wallet that cannot is named, with the reason it
  // gives, so nobody plays sixty seconds for a record that was never going to exist.
  const sup = wallet.support();
  if (!sup.ok) {
    playAnyway(`${sup.why} This round is still playable, but nothing it decides can be written from this browser. On a phone, open this page inside Phantom's or Solflare's own browser; on a computer, install Phantom or Solflare and set it to devnet.`);
    return false;
  }
  // A wallet that supports devnet but is sitting on mainnet would fail inside its own
  // simulation at the end of the round, so the page asks which chain it is on first.
  const wrongChain = await wallet.networkProblem();
  if (wrongChain) {
    playAnyway(`${wrongChain} This round is still playable, but nothing it decides can be written until the wallet is on devnet.`);
    return false;
  }
  try {
    const who = wallet.confirmedAddress() || (await wallet.connect());
    let lamports = await wallet.balanceLamports(who);
    if (!lamports) {
      say(`This wallet has 0 devnet SOL, so the site is sending it 0.03… ${DRIP_NOTICE}`);
      await new Promise((r) => setTimeout(r, 700));
      let j;
      try {
        const r = await fetch("/api/drip", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: who }) });
        j = await r.json();
      } catch (e) {
        j = { ok: false, error: e && e.message ? e.message : String(e) };
      }
      if (!j.ok) {
        const already = /already took its drip/i.test(String(j.error || ""));
        playAnyway(already
          ? "This address already had its drip and there is no second one for an address, so it cannot sign here until it has devnet SOL."
          : `The site's drip failed: ${j.error || "unknown reason"}. Nothing was sent.`);
        return false;
      }
      for (let i = 0; i < 20 && !lamports; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        lamports = await wallet.balanceLamports(who);
      }
      if (!lamports) { playAnyway("The drip was sent but has not landed yet."); return false; }
      say("0.03 devnet SOL sent · devnet only, worth nothing · covers a room, a few records and the record asset.");
    } else {
      say(`Wallet connected: ${who.slice(0, 4)}\u2026${who.slice(-4)}. Your call is signed at the end of the round.`);
    }
    return true;
  } catch (e) {
    playAnyway(`The wallet did not connect: ${e && e.message ? e.message : String(e)}.`);
    return false;
  }
}

/* The public round is one room with two seats, and the room id is the hour, so a second
   player opening this page in the same hour derives the same room and finds the seat.
   Nothing about that is a guess: the address comes from the same program, mint and id. */
/* The case for an hour is a pure function of the hour over a frozen list: the bucket picks
   the slot, and the slot holds a mint that never moves. It reads nothing that a rebuild can
   reorder, so the same hour gives the same case on every load and in every deploy. */
function caseMintForHour(ms) {
  const list = state.cases || [];
  if (!list.length) return null;
  return list[Math.floor(ms / 3600000) % list.length];
}
function caseTokenForHour(ms) {
  const mint = caseMintForHour(ms);
  if (!mint || !state.tokens) return null;
  return state.tokens.find((t) => t.mint === mint) || null;
}
/* The kicker's room number is written here, never into the served HTML: a number baked at build
   time is the build hour's room, and a cold load would show it until boot. Without JavaScript the
   kicker says "Public room" and claims no room at all. */
function paintKickerRoom() {
  const el = $("mh-round-wrap");
  const h = currentHour();
  const bucket = h.bucket;
  if (el) el.textContent = " \u00b7 room " + String(bucket);
  // This hour's room can already be finished by two other people, and then Join is a dead end. A
  // judge reading the front page deserves to know that before pressing anything, so the kicker
  // reads the room's state once and says it. Only the words change here: the bucket, the case and
  // the room id are untouched, and if the read fails the plain room number stands.
  if (!h.token || typeof wallet === "undefined" || !wallet || typeof wallet.roomSnapshot !== "function") return;
  // Fail closed. Until the room has been read the page must not name a room to join and must not
  // leave the join enabled, because "unknown" is not "open": on 12 Dec three of seven fresh loads
  // had a read that never arrived, and the page then offered a closed room as joinable.
  hourRoomState = "checking";
  paintJoinLabel();
  paintRoundLine();
  const paintFinished = () => {
    const cur = $("mh-round-wrap");
    if (!cur) return;
    const nh = currentHour((bucket + 1) * 3600000);
    hourRoomOver = bucket;
    hourRoomState = "over";
    paintJoinLabel();
    cur.textContent = ` \u00b7 room ${bucket} is finished for this hour \u00b7 next public round ${hourLabel(bucket + 1)}${nh.token ? ` with case ${sym(nh.token)}, room ${bucket + 1}` : ""}`;
    // The line under the title used to keep offering "the room you join now" for the room the
    // kicker had just called finished. One of the two had to move, and the room is the fact.
    const here = $("case-now");
    if (here && nh.token) {
      here.innerHTML = `This hour's room is finished. The next public round opens at <strong>${hourLabel(bucket + 1)}</strong> your local time with case <strong>${esc(sym(nh.token))}</strong> (hour ${bucket + 1} mod ${state.cases.length}), room ${bucket + 1}. Until then a round here is a solo practice room, and the chain marks it practice.`;
    }
  };
  // One read is flaky, so it is retried a bounded number of times with a short backoff, and a
  // retry that succeeds paints the finished state at that moment instead of waiting for the
  // 30-second refresh. When every attempt fails the page stays neutral and the join stays shut.
  const readRoom = (attempt) => {
    // A read that never answers must not leave the page saying "checking" forever: each attempt
    // is bounded, so the page always reaches finished, open, or a neutral failure.
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("the room read did not answer")), 3000));
    Promise.race([wallet.roomSnapshot(h.token.mint, bucket), timeout]).then((snap) => {
      if (bucket !== Math.floor(Date.now() / 3600000)) return; // the hour turned while reading
      if (snap && roomIsOver(snap)) { paintFinished(); return; }
      hourRoomState = "open";
      paintJoinLabel();
      paintRoundLine();
    }).catch(() => {
      if (attempt < 3) { setTimeout(() => readRoom(attempt + 1), 700 * attempt); return; }
      hourRoomState = "unknown";
      paintJoinLabel();
      paintRoundLine();
    });
  };
  readRoom(1);
}
function hourLabel(roomId) {
  const d = new Date(Number(roomId) * 3600000);
  return String(d.getHours()).padStart(2, "0") + ":00";
}
function clockToNextHour() {
  const now = Date.now();
  const nextAt = (Math.floor(now / 3600000) + 1) * 3600000;
  const left = Math.max(0, nextAt - now);
  return `${Math.floor(left / 60000)}m ${String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}s`;
}
/* One reading of the clock, and everything the join needs comes from it: the case, the room id,
   and the words on the control. A page left open across the hour must not open last hour's room,
   which is exactly what a value captured at page load does. */
function currentHour(now = Date.now()) {
  const bucket = Math.floor(now / 3600000);
  const mint = caseMintForHour(now);
  const token = mint && state.tokens ? state.tokens.find((t) => t.mint === mint) || null : null;
  return { bucket, mint, token };
}
function hourCaseName(h) {
  return h.token ? h.token.symbol || String(h.token.mint).slice(0, 4) : "no case in this build";
}
/* The case card is a payload, not a label: loadToken paints it once at boot and only again on
   "Next case" or after a wallet step. Left open across the hour, the card kept showing the previous
   hour's case while the line above it already named the new one. This follows the hour and reloads
   the card, but only before a round has started: once a round is under way the case it opened with
   must not change under the player. */
let cardHour = null;
function followHour() {
  const bucket = Math.floor(Date.now() / 3600000);
  if (cardHour === null) { cardHour = bucket; return; }
  if (bucket === cardHour) return;
  cardHour = bucket;
  if (!isHomeFlow() || homeStep !== 1) return;
  if (!state.tokens || !state.tokens.length) return;
  const mint = caseMintForHour(Date.now());
  const i = mint ? state.tokens.findIndex((t) => t.mint === mint) : -1;
  if (i < 0 || i === state.index) return;
  state.index = i;
  loadToken(i);
}

/* The join control names the room and the case it will open, read from the clock now, so a stale
   target is visible before the press instead of after it. */
/* Set by paintKickerRoom when this hour's room is read as over. The kicker then says the hour's
   room is finished and names the next round, so the join control has to say the same thing: it
   used to keep offering the closed room's id and case for the rest of the hour. */
let hourRoomOver = null;
/* null until paintKickerRoom has an answer: "checking", "open", "over", or "unknown" when every
   attempt failed. The join control and the case line read it so that neither can assert
   joinability from a state the page does not know. */
let hourRoomState = null;
function paintJoinLabel() {
  const b = $("go-public");
  if (!b) return;
  const h = currentHour();
  if (hourRoomOver !== null && hourRoomOver !== h.bucket) { hourRoomOver = null; hourRoomState = null; }
  if (hourRoomState === "checking" || hourRoomState === "unknown") {
    b.textContent = hourRoomState === "checking" ? "Checking this hour's room\u2026" : "This hour's room could not be read";
    b.disabled = true;
    b.title = hourRoomState === "checking"
      ? "Reading this hour's room from devnet before naming it. The join opens once the room has been read."
      : "The room for this hour could not be read from devnet, so this page will not claim it can be joined. Reload to try again; the practice round in this browser still runs.";
    return;
  }
  if (hourRoomOver === h.bucket) {
    const nh = currentHour((h.bucket + 1) * 3600000);
    b.textContent = `This hour's room is finished \u00b7 next round ${hourLabel(h.bucket + 1)}`;
    b.disabled = true;
    b.title = `Room ${h.bucket} is closed for this hour and cannot be joined again. The next public round is at ${hourLabel(h.bucket + 1)}${nh.token ? ` with case ${sym(nh.token)}, room ${h.bucket + 1}` : ""}. The practice round in this browser still runs.`;
    return;
  }
  b.disabled = false;
  b.textContent = `Join room ${h.bucket} \u00b7 ${hourCaseName(h)}`;
  b.title = `Opens the ${hourLabel(h.bucket)} round now: room ${h.bucket}, case ${hourCaseName(h)}.`;
}
function refreshHourLabels() {
  paintKickerRoom();
  paintRoundLine();
  paintJoinLabel();
  paintRoundInstruction();
}
/* What the round is about to do, in words, on the screen where the vote happens. A solo round
   closes when the player votes and has no window at all; the sixty-second window belongs to a
   public room, where the second seat has to be given its time. */
function paintRulingNote() {
  const el = $("ruling-note");
  if (!el) return;
  el.textContent = state.room.mode === "public"
    ? "Devnet. The clock starts when the second seat arrives, and the window is sixty seconds from then. When the round closes your wallet signs the ruling to a record on devnet."
    : "Devnet. A solo round has no window: it closes when you vote, and nothing is written before that. The sixty seconds belong to a public room, where the second seat is given its time.";
}
/* A solo round has no window on chain: its room is opened, seated and clocked by the vote itself.
   So the solo screen carries no countdown and no window sentence, and the public screen keeps both.
   The paragraph under the mode toggle is written per mode for the same reason: in solo it is the
   only place left that could mention a window, and it must not. */
function paintClockVisibility() {
  const solo = state.room.mode === "solo";
  document.body.classList.toggle("solo-round", solo);
  const el = $("mode-explain");
  if (!el) return;
  const canWrite = !!wallet.connectedAddress();
  el.textContent = solo
    ? canWrite
      ? "A solo round runs solo: the seats stay at 1 of 2, and a practice record is written when you vote, marked practice on chain. That record is not a public record: a public record needs a second seat, and that is the other mode on this toggle."
      : "A solo round runs solo: the seats stay at 1 of 2. No wallet is connected, so nothing is written to devnet in this round. Connect a wallet and your vote writes a practice record, marked practice on chain; that record is still not a public record, because a public record needs a second seat."
    : "A public record needs a second seat. Until someone takes the other one you are alone in the room: the round runs solo, the seats stay at 1 of 2, and if the window closes before a second player arrives nothing is written.";
}
function paintRoundInstruction() {
  const el = $("instr");
  if (!el) return;
  el.innerHTML = state.room.mode === "public"
    ? "You are the judge. <b>60 seconds.</b> RUG or REAL"
    : "You are the judge. <b>Rug or real.</b> A solo round closes on your vote; the sixty seconds belong to a public room.";
}
/* Set by boot: the room page's join control uses the same path as the home page's. */
let startPublicJoin = null;
/* The seat this browser believes it holds. Filled only from a read of the room, never from the
   local note alone: a lock that outlives its room must not be shown or trusted. */
let heldSeat = null;
// True only when reconcileWait confirmed this wallet's seat on chain. The seat line names the
// check that was made, so it may only claim a verified seat.
let heldSeatVerified = false;
const PHANTOM_URL = "https://phantom.com/download";
const SOLFLARE_URL = "https://solflare.com/download";
/* Both install links are the wallets' own download pages, fetched and read before they were put
   here. phantom.com/download answers 200; solflare.com/download serves the page to a browser and
   answers a bare curl with a Cloudflare error, which is why it was checked by reading the page. */
function installLinks() {
  return `<a href="${PHANTOM_URL}" target="_blank" rel="noopener">Phantom</a> or <a href="${SOLFLARE_URL}" target="_blank" rel="noopener">Solflare</a>`;
}
/* The sentence for a room that needs a wallet this browser does not have, written where the mode
   is chosen and again above the vote, so it is read before the ruling rather than after it. */
function walletDoorSentence() {
  const sup = wallet.support();
  if (sup.ok) return null;
  if (sup.name) {
    return `${esc(sup.name)} cannot sign on devnet from this page, so nothing this room decides can be written. Switch it to devnet, or play the practice round in this browser, which writes nothing to devnet.`;
  }
  return `A public room needs a Solana wallet on devnet. This browser has none, so the round can run but nothing it decides can be written. Install ${installLinks()}, set it to devnet, then reload this page. The practice round in this browser writes nothing to devnet either way.`;
}
function paintWalletDoor() {
  const s = state.room.mode === "public" ? walletDoorSentence() : null;
  for (const id of ["mode-wallet", "pre-vote-wallet"]) {
    const el = $(id);
    if (!el) continue;
    el.innerHTML = s || "";
    el.classList.toggle("hidden", !s);
  }
}
/* A seat lock is a note this browser wrote to itself, and a note can outlive the room it names.
   Before the page claims a seat, it reads the room the note names: if the room is gone, or this
   wallet is not among its seats, the note is dropped and nothing claims it. */
async function reconcileWait() {
  const w = storedWait();
  if (!w || !w.roomId || !w.mint) { rememberWait(null); return null; }
  let snap = null;
  try { snap = await wallet.roomSnapshot(w.mint, w.roomId); } catch (e) { snap = null; }
  if (!snap) { rememberWait(null); return null; }
  const me = wallet.connectedAddress();
  const seated = me && Array.isArray(snap.seats) ? snap.seats.some((x) => x && (x.player === me || x.key === me)) : false;
  if (me && !seated) { rememberWait(null); return null; }
  // Only a seat this wallet was just found in on chain may be called verified.
  heldSeatVerified = Boolean(me && seated);
  return w;
}
/* A waiting state has to say what is happening, how long it can last, and how to get out.
   No spinner without a way out: the clock counts to the next round and one link leaves. */
let waitAbort = null;
let waitTimer = null;
let waitPainted = -1;
// Set when the player asks for a solo record while the public round waits for a
// second seat, so the exit runs the solo round instead of only stopping the wait.
let wantSolo = false;
const WAIT_KEY = "trutinar:waiting";
function storedWait() {
  try { return JSON.parse(sessionStorage.getItem(WAIT_KEY) || "null"); } catch (e) { return null; }
}
function rememberWait(v) {
  try { if (v) sessionStorage.setItem(WAIT_KEY, JSON.stringify(v)); else sessionStorage.removeItem(WAIT_KEY); } catch (e) { /* private mode */ }
}
function stopWaiting() {
  if (waitTimer) { clearInterval(waitTimer); waitTimer = null; }
  waitPainted = -1;
  // The waiting panel's timer and the live panel's timer are the same idea: one state at a time.
  // Clearing the phase here is what stops the old wait from painting over a round that started.
  phaseState = null;
  if (phaseTimer) { clearInterval(phaseTimer); phaseTimer = null; }
}
/* The live part of a public round. The waiting panel used to be the only state the page had, so a
   round that had started, taken both rulings and moved to the rollup still showed the sentence
   about waiting for a second player. These two functions paint the phase the wallet is actually in,
   with its own countdown, and the words for each phase live in roundpanel.js where they are tested. */
let phaseState = null;
let phaseTimer = null;
function renderPhase() {
  if (!phaseState) return;
  const panel = phasePanel(phaseState);
  if (!panel) return;
  setWriteStatus(panel.status);
  setWriteMsg(panel.html);
  const wb = $("h-wconnect");
  // Disabled already stops the click. The handler is kept, because a later state that re-enables
  // this control must not leave it looking live with nothing attached.
  if (wb) { wb.textContent = panel.button; wb.disabled = true; }
}
function paintPhase(next) {
  phaseState = { ...phaseState, ...next };
  renderPhase();
  if (phaseTimer) return;
  phaseTimer = setInterval(() => {
    if (!phaseState || typeof phaseState.seconds !== "number" || phaseState.seconds <= 0) {
      clearInterval(phaseTimer); phaseTimer = null; return;
    }
    phaseState.seconds -= 1;
    renderPhase();
  }, 1000);
}
/* Every status line the wallet prints passes through here. Only the ones that mean a phase of a
   live round do anything; the rest are signature prompts and confirmations and are left alone. */
function applyRoundPhase(text, roomId) {
  const hit = phaseFromStatus(text);
  if (!hit) return;
  paintPhase({ ...hit, roomId: roomId ? String(roomId) : null, layer: state.roundLayer, hourText: roomId ? hourLabel(roomId) : null });
}
function paintWaiting({ seats, cap, roomId }) {
  // The wait used to overwrite the one sentence that explained a failed hand-off, so a player was
  // told the round was waiting when the truth was that it had fallen back to the base layer. The
  // wait line now carries the layer, and the reason stays in the message panel.
  setWriteStatus(`waiting for a second seat \u00b7 ${seats} of ${cap}${state.roundLayer === "base" ? " \u00b7 this round is on the Solana base layer, not the rollup" : state.roundLayer === "rollup" ? " \u00b7 the room is on the rollup" : ""}`);
  const el = $("h-wmsg");
  if (!el) return;
  // The button must not say "signing in your wallet" while the page is waiting for
  // another player: nothing is being signed at that moment.
  const wb = $("h-wconnect");
  if (wb) {
    // Nothing is being signed while the page waits for another person, so the control must not say
    // it is. The way out is the practice link in the panel below, which is where a player looks
    // for one; this button states the fact and stays out of the way.
    wb.textContent = "Waiting for the second seat";
    wb.disabled = true;
  }
  if (waitPainted === seats && waitTimer) return;
  waitPainted = seats;
  el.innerHTML = `<strong>You hold seat ${seats} of ${cap} in the ${hourLabel(roomId)} public round.</strong> The seat is held for the hour and cannot be given back early; nothing is being signed right now and nothing is written until a second player takes the other seat. A public round needs two people, and nobody takes that seat for you. Waiting is optional: a solo practice record writes now, and the chain marks it <strong>practice</strong>. The clock starts the moment a second player arrives, and the ruling window is sixty seconds from then. The next public round opens at ${hourLabel(Number(roomId) + 1)} your local time, in <span id="h-waitclock">${clockToNextHour()}</span>. If you would rather watch a real two-person round before you play one, <a href="/replay/">the replay page walks through one</a>. You can check the seat yourself: <a class="mono" href="/room/${state.tokens[state.index].mint}/${roomId}/">room ${roomId} on devnet</a> <a href="#" id="h-solo-now">Write a solo practice record now</a> \u00b7 <a href="#" id="h-leave">Leave this round</a>`;
  const sn = $("h-solo-now");
  if (sn) sn.onclick = (ev) => {
    ev.preventDefault();
    wantSolo = true;
    setWriteStatus("switching to a solo record\u2026");
    if (waitAbort) waitAbort.aborted = true;
  };
  const lv = $("h-leave");
  if (lv) lv.onclick = (ev) => {
    ev.preventDefault();
    wantSolo = false;
    if (waitAbort) waitAbort.aborted = true;
    setWriteStatus("leaving the round\u2026");
  };
  if (waitTimer) clearInterval(waitTimer);
  waitTimer = setInterval(() => {
    const c = $("h-waitclock");
    if (!c) { stopWaiting(); return; }
    c.textContent = clockToNextHour();
  }, 1000);
}
/* One closing screen for both rooms: a solo room writes a practice record and says so, a
   public round writes the record the page promised. Kept in one place so the two cannot
   drift apart. */
function paintWritten(res, isSolo) {
  const btn = $("h-wconnect");
  // The round is over: no phase may paint over the record screen.
  phaseState = null;
  if (phaseTimer) { clearInterval(phaseTimer); phaseTimer = null; }
  // Only now is there a ruling: the record exists, so the stamp may say so.
  const stamp = $("h-stamp");
  if (stamp && state.pick) {
    const rug = state.pick === "rug";
    stamp.className = "stamp " + (rug ? "rug" : "real");
    stamp.innerHTML = `${rug ? "Rug" : "Real"}<small>player's ruling \u00b7 on chain</small>`;
  }
  setWriteStatus(isSolo ? "record written \u00b7 practice" : "record written");
  const rsChain = $("rs-chain");
  if (rsChain)
    rsChain.innerHTML = res.recordSignature
      ? `record written \u00b7 <a href="https://explorer.solana.com/tx/${res.recordSignature}?cluster=devnet" target="_blank" rel="noopener">record_result <span class="mono">${res.recordSignature.slice(0, 8)}\u2026</span></a>`
      : `record already on chain \u00b7 <a href="/room/${state.room.mint}/${state.room.roomId}/">this room's page</a> has it`;
  const head = $("rs-head");
  if (head) head.textContent = isSolo ? "The practice record this round wrote" : "The round you just closed";
  const me = wallet.connectedAddress();
  // Which layer the round actually ran on. The round reports it; nothing here infers it from the
  // build, because a room that could not be handed to the rollup still plays, on the base layer,
  // and a player reading this screen is owed the difference rather than the word "written".
  // Every round says which layer it ran on, practice included: a solo record is still a record,
  // and a player who was told nothing could reasonably assume the rollup.
  const layer = res.onRollup
    ? isSolo
      ? " The round ran on MagicBlock's Ephemeral Rollup, and the room was handed back to Solana before this record was written on it."
      : " Both rulings and the close ran on MagicBlock's Ephemeral Rollup, and the room was handed back to Solana before this record was written on it."
    : " This round ran on the Solana base layer, not on the rollup: the room could not be handed over, and nothing on this screen claims it was.";
  // The record itself carries no layer: a round that ran on the rollup and a round that ran on the
  // base layer write the same account shape. Saying so is the difference between a claim and a
  // check, so the screen points at what actually proves the layer.
  const layerProof = " The record itself does not say which layer the round ran on: a rollup round and a base-layer round write the same record. What proves the layer is the room's own transaction history, on the room page.";
  setWriteMsg(`${isSolo ? "Practice record written and saved to your track record." : "Record written."}${layer}${layerProof} <strong>Your track record lives at <a href="/player/${me}">/player/${me.slice(0, 4)}\u2026${me.slice(-4)}</a></strong>: every seat you have taken, with the vote and the time, in one place you can come back to. It is a public key, not a verified name, and it records what you called, never why.${isSolo ? " This one is labelled practice on chain, so it is not a public record; a public record needs a second seat, and you can <a href=\"/\">play a public round</a> to write one." : ""} <span class="src">(${res.recordSignature ? `<a href="https://explorer.solana.com/tx/${res.recordSignature}?cluster=devnet" target="_blank" rel="noopener">record_result transaction</a>` : "record already on chain"}${res.submitSignature ? ` \u00b7 <a href="https://explorer.solana.com/tx/${res.submitSignature}?cluster=devnet" target="_blank" rel="noopener">submit_verdict transaction</a>` : ""})</span>`);
  if (btn) { btn.textContent = "written"; btn.classList.add("hidden"); }
}

async function wireWallet(t, verdict) {
  const btn = $("h-wconnect");
  const addrEl = $("h-vaddr");
  if (!btn || !addrEl) return;
  // Both modes write. A solo round has one real seat, so the record it writes is marked
  // practice on chain (mode byte 1), and this page says that before anything is signed.
  // No seat is filled and no second player is simulated in the room.
  const isSolo = state.room.mode !== "public";
  // Said before anything is signed, not after: a solo room cannot produce a public record,
  // because the program only writes one when two or more seats have voted. A visitor who
  // lands alone should know that before they spend a signature, and know the way out.
  const practiceNote = isSolo
    ? "This is a solo room: one real seat, so the record it writes is marked <strong>practice</strong> on chain and is <strong>not a public record</strong>. It still lands in your own track record and anyone can read it. A public record needs a second seat: <a href=\"/\">play a public round</a> to write one."
    : "";
  setWriteStatus(isSolo ? "not written yet \u00b7 practice" : "not written yet");
  setWriteMsg(practiceNote);
  writeStarted = false;
  let address = null;
  try {
    address = await wallet.verdictAddress(t.mint, state.roomId);
  } catch (e) {
    addrEl.textContent = "address not derived: " + (e && e.message ? e.message : String(e));
    return;
  }
  addrEl.innerHTML = `<a href="https://explorer.solana.com/address/${address}?cluster=devnet" target="_blank" rel="noopener">${address.slice(0, 8)}\u2026${address.slice(-6)}</a>`;
  const addrLab = $("h-vaddr-label");
  if (addrLab) addrLab.textContent = isSolo ? "practice verdict address \u00b7 nothing written yet" : "verdict account address";
  addrEl.title = address;

  const support = wallet.support();
  if (support.ok) {
    wallet.networkProblem().then((wrong) => {
      if (!wrong) return;
      btn.disabled = true;
      btn.textContent = "This wallet is not on devnet";
      setWriteStatus("not signed");
      setWriteMsg(`${wrong} The address above is derived from this room and is where the record would be written; nothing exists there until a wallet signs it, so this case can be written once the wallet is on devnet.`);
    });
  }
  if (!support.ok) {
    // Nothing this button can do would work in this browser, so it is not drawn as a button:
    // the sentence under it says what to do instead. A disabled control whose whole job is to
    // say it cannot be used reads as a broken page.
    btn.hidden = true;
    btn.style.display = "none";
    btn.disabled = true;
    btn.textContent = support.name ? `This wallet cannot write here` : "No wallet in this browser";
    setWriteMsg(`${support.why} A record is signed by a devnet wallet inside this page: on a computer, install ${installLinks()} and set it to devnet; on a phone, open this page inside Phantom's or Solflare's own browser. The address above is derived from this room and is where a ${isSolo ? "practice verdict" : "verdict"} would be written; nothing exists there until a wallet signs it, so this case can be written later with a wallet that can sign devnet.`);
    return;
  }

  const go = async () => {
    if (writeStarted) return;
    // A page that stopped waiting on a signature does not know whether it landed, and a second run
    // could write a second record for the same room. While an attempt is unresolved, the chain is
    // asked first and nothing is signed until it answers.
    if (unresolvedRecord) {
      const u = unresolvedRecord;
      btn.disabled = true;
      setWriteStatus("checking what the chain says about the last attempt");
      let seen;
      try {
        seen = await wallet.recordOutcome(u);
      } catch (e) {
        setWriteStatus("unknown");
        setWriteMsg(`<strong>Still unknown.</strong> The chain could not be read (${esc((e && e.message) || String(e))}), so nothing was signed and no second record can have been written.`);
        btn.disabled = false;
        return;
      }
      if (seen.state === "landed") {
        unresolvedRecord = null;
        writeStarted = false;
        btn.disabled = true;
        btn.textContent = "Record already written";
        setWriteStatus("record written");
        setWriteMsg(`<strong>The earlier attempt did land.</strong> The record for room ${esc(String(u.roomId))} is the account at <a class="mono" href="https://explorer.solana.com/address/${esc(seen.verdict)}?cluster=devnet" target="_blank" rel="noopener">${esc(String(seen.verdict).slice(0, 8))}\u2026</a>, so nothing was signed a second time and no second record exists.`);
        return;
      }
      if (seen.state === "unknown") {
        setWriteStatus("unknown");
        setWriteMsg("<strong>Still unknown.</strong> The chain answered neither the transaction nor the room, and it did not answer cleanly, so this page will not sign again until it can. Reload the page and check the wallet before retrying.");
        btn.disabled = false;
        return;
      }
      if (seen.state === "landed-no-record") {
        // The ruling is in the room but no record account exists, so a retry cannot duplicate a
        // record. Say that before allowing one, rather than let it look like the same write.
        unresolvedRecord = null;
        setWriteStatus("ruling on chain, no record");
        setWriteMsg(`<strong>Your ruling for room ${esc(String(u.roomId))} is on chain, but no record was written from it.</strong> There is no record account for that room, so a retry cannot write a second one. Pressing again starts a fresh round, and a fresh round writes a new record.`);
        btn.disabled = false;
        btn.textContent = isSolo ? "Write the practice record with this wallet" : "Write the record with this wallet";
      } else {
        unresolvedRecord = null;
        setWriteStatus("nothing was written");
        btn.disabled = false;
      }
    }
    let fellBack = false;
    let attempt = null;
    try {
      const who = wallet.confirmedAddress() || (await wallet.connect());
      let lamports = await wallet.balanceLamports(who);
      if (!lamports) {
        // A newcomer connects and plays. A zero balance fills itself,
        // with no control to hunt for, and one line says what happened.
        setWriteStatus("balance is zero \u00b7 asking the site for devnet SOL");
        setWriteMsg(`This wallet has 0 devnet SOL, so the site is sending it 0.03\u2026 ${DRIP_NOTICE}`);
        await new Promise((r) => setTimeout(r, 700));
        let j;
        try {
          const r = await fetch("/api/drip", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: who }) });
          j = await r.json();
        } catch (e) {
          j = { ok: false, error: e && e.message ? e.message : String(e) };
        }
        if (!j.ok) {
          // A wallet that already took its drip gets the ceiling, not a maybe.
          const already = /already took its drip/i.test(String(j.error || ""));
          setWriteStatus("not signed");
          setWriteMsg(already
            ? "This address already had its drip and there is no second one for an address, so it cannot sign here until it has devnet SOL."
            : `The site's drip failed: ${j.error || "unknown reason"}. Nothing was sent and nothing was signed.`);
          return;
        }
        for (let i = 0; i < 20 && !lamports; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          lamports = await wallet.balanceLamports(who);
        }
        if (!lamports) {
          setWriteStatus("not signed");
          setWriteMsg("The drip was sent but has not landed yet, so nothing was signed. Reload in a moment and press again.");
          return;
        }
        setWriteMsg("0.03 devnet SOL sent \u00b7 devnet only, worth nothing \u00b7 covers a room, a few records and the record asset.");
      }
      // A record is only worth writing if the snapshot behind it can be read again later. The
      // build archives every payload it publishes, so this check should always pass; if it does
      // not, the payload this page holds is not archived and a record written now would be a
      // number nobody could re-check. Refuse before the first signature.
      const hash = String(t.evidence_hash || "").toLowerCase();
      const archivedHere = await fetch(`/data/payloads/${hash}.json`, { cache: "no-store" }).then((r) => r.ok).catch(() => false);
      if (!archivedHere) {
        setWriteStatus("not signed");
        setWriteMsg("The snapshot behind this case is not archived on this build, so a record written now could not be re-read against the data it was scored on. Nothing was signed and nothing was sent. Try again after the next payload build.");
        return;
      }
      writeStarted = true;
      btn.disabled = true;
      btn.textContent = "signing in your wallet\u2026";
      setWriteMsg("");
      // The hour's public round. One room, two seats, the same case for everyone in the
      // hour. If it cannot be done, the solo room still writes and the page says which
      // record it got, so nothing here can leave a visitor with a broken round.
      if (state.shared) {
        const shared = state.shared;
        // The pick panel was written when the page may still have been describing a solo room, and
        // nothing repainted it after the join. Clear it here, so the public round's own states are
        // the only thing on the panel and the header cannot say public while the panel says practice.
        setWriteStatus("not written yet");
        setWriteMsg("");
        waitAbort = { aborted: false };
        wantSolo = false;
        rememberWait({ roomId: shared.roomId, mint: t.mint, at: Date.now() });
        attempt = { mint: t.mint, roomId: shared.roomId, player: wallet.connectedAddress() };
        setTimeout(async () => {
          if (!/signing in your wallet/i.test(btn.textContent || "")) return; // the flow moved on
          try {
            const snap = await wallet.roomSnapshot(t.mint, shared.roomId);
            const who = wallet.connectedAddress();
            const seated = snap && (snap.seats || []).some((x) => x && x.player === who);
            if (seated) {
              // The seat is on chain, so this is not a failed signature: the round simply has no
              // second seat yet, and the sixty second window has not started. Say that, with the
              // room account to check it against, instead of leaving the page claiming it is
              // signing something.
              paintWaiting({ seats: (snap.seats || []).length, cap: snap.seatCap || snap.seat_cap || 2, roomId: shared.roomId });
              return;
            }
            stopWaiting();
            writeStarted = false;
            btn.disabled = false;
            btn.textContent = "Join the round again";
            setWriteStatus("nothing signed");
            setWriteMsg("Nothing was signed: after 20 seconds this hour's room still does not exist on chain, so the wallet never answered the signature request. No transaction was sent and nothing is being retried. Press Join the round again, or play a practice round, which writes nothing.");
          } catch (_) { /* a failed read must not become a claim about the chain */ }
        }, 20000);
        try {
          const res = await wallet.runPublicRound({
            mint: t.mint,
            roomId: shared.roomId,
            verdict,
            fragilityAtOpen: t.fragility === null ? 0 : t.fragility * 10,
            evidenceHash: t.evidence_hash || "",
            onStatus: (text) => {
              // The layer is a fact about the chain, not about what one page happened to print.
              // Each page reads the room's owner and the two screens then agree; before this, the
              // host said "Ephemeral Rollup" and the second seat said "base layer" in the same round.
              if (/stayed on the base layer/i.test(text)) state.roundLayer = "base";
              else if (/belongs to the rollup|hand the room to the rollup/i.test(text)) state.roundLayer = "rollup";
              wallet.layerOf(t.mint, shared.roomId).then((l) => { if (l) state.roundLayer = l; }).catch(() => {});
              setWriteStatus(text);
              if (/^sign:/.test(text)) btn.textContent = "signing in your wallet\u2026";
              // A phase line replaces the panel with the state the round is in. This is the line
              // that clears the waiting sentence the moment the round goes live.
              applyRoundPhase(text, shared.roomId);
            },
            onWaiting: paintWaiting,
            signal: waitAbort,
          });
          stopWaiting();
          rememberWait(null);
          paintWritten(res, false);
          return;
        } catch (e) {
          stopWaiting();
          if (e && e.code === "LEFT") {
            // Left on purpose, so nothing was written and the page says exactly that.
            writeStarted = false;
            if (wantSolo) {
              // The player asked for a solo record while the public round was waiting.
              // That is a different round with a different room, so it runs now instead
              // of leaving them on a message with nothing happening.
              wantSolo = false;
              state.shared = null;
              state.room.mode = "solo";
              state.roomId = Date.now();
              btn.textContent = "Write the practice record with this wallet";
              btn.disabled = false;
              setWriteMsg("Switching to a solo practice record: it is marked practice on chain, one seat, no second player needed. Nothing has been signed yet.");
              writeStarted = false;
              setTimeout(() => { if (!writeStarted) go(); }, 50);
              return;
            }
            btn.disabled = false;
            btn.textContent = "Join the round again";
            btn.onclick = go;
            setWriteStatus("left the round");
            setWriteMsg(`You left the ${hourLabel(shared.roomId)} public round, so nothing was recorded. Your seat stays in that room until the hour ends, and the next public round opens at ${hourLabel(Number(shared.roomId) + 1)} your local time. <a href="#" id="h-solo">Play a solo practice round instead</a>`);
            const sl = $("h-solo");
            if (sl) sl.onclick = (ev) => { ev.preventDefault(); state.shared = null; state.room.mode = "solo"; state.roomId = Date.now(); btn.textContent = "Write the practice record with this wallet"; btn.disabled = false; setWriteMsg("Solo room ready: the record it writes is marked practice on chain. Nothing has been signed yet."); };
            return;
          }
          // An unconfirmed transaction is not a failed one. Falling back to a solo room here
          // could write a second record for a round that did land, so the page stops and says
          // it does not know.
          if (e && e.code === "UNCONFIRMED") {
            stopWaiting();
            writeStarted = false;
            btn.disabled = false;
            btn.textContent = "Check the record before retrying";
            setWriteStatus("unknown");
            setWriteMsg(e.message);
            if (attempt) unresolvedRecord = { ...attempt, sig: e.sig || null };
            return;
          }
          // A failure on this page is not proof the round failed: the room may have been closed
          // and recorded by the second seat or by the other player's browser. On
          // 12 Dec this path told a player the round "did not go through" while its record was
          // already on chain. The chain is asked before the page says anything about the outcome.
          const why = e && e.message ? e.message : String(e);
          // Two pages close the same room at the same second. One of them is refused, and the
          // record the other one writes lands a moment later, so a single read here says "nothing"
          // about a round that worked. On 22 Dec the second seat's screen ended on "the cluster
          // refused it" while the record was on chain two seconds later. Wait for it, then say what
          // happened instead of reporting a refusal as that player's failure.
          let seenHere = null;
          for (let i = 0; i < 12; i++) {
            try {
              seenHere = await wallet.recordOutcome({ mint: t.mint, roomId: shared.roomId, player: wallet.connectedAddress() });
            } catch (_) { seenHere = null; }
            if (seenHere && seenHere.state === "landed") break;
            await new Promise((r) => setTimeout(r, 2000));
          }
          if (seenHere && seenHere.state === "landed") {
            writeStarted = false;
            btn.disabled = true;
            btn.textContent = "Record written";
            setWriteStatus("record written");
            const refused = /refused|custom program error|simulation failed/i.test(why);
            setWriteMsg(`<strong>The round is closed and its record is on chain${refused ? ", written by the other seat" : ""}.</strong> ${refused ? "This page's own close was refused because the other seat had already closed the room, which is the outcome the round wanted: nothing is wrong with your ruling, and nothing you did failed." : `This page stopped with "${esc(why)}" before it could report that itself.`} The record is at <span class="mono">${esc(String(seenHere.verdict).slice(0, 8))}\u2026${esc(String(seenHere.verdict).slice(-6))}</span>, and the round page for room ${esc(String(shared.roomId))} shows it.`);
            return;
          }
          // The room is closed and its rulings are on it, but the record is not written: the close
          // and the hand-back landed and record_result did not. That round can be finished without
          // starting a new one, so the page offers the one control that finishes it.
          if (seenHere && seenHere.state === "landed-no-record") {
            writeStarted = false;
            btn.disabled = false;
            btn.textContent = "Write the record now";
            const finish = async () => {
              btn.disabled = true;
              btn.textContent = "writing the record\u2026";
              try {
                const r = await wallet.writeRecordOnly({
                  mint: t.mint,
                  roomId: shared.roomId,
                  onStatus: (x) => setWriteStatus(walletStepText(x)),
                });
                paintWritten({ recordSignature: r.recSig, submitSignature: null, verdictAddress: r.verdictAddress, onRollup: state.roundLayer === "rollup", drawn: true, practice: false, publicRound: true }, false);
              } catch (err) {
                btn.disabled = false;
                btn.textContent = "Write the record now";
                setWriteStatus("closed, not recorded");
                setWriteMsg(`<strong>The record is still not written.</strong> ${esc(String((err && err.message) || err))} The room is closed and its rulings are on it, so this control can be pressed again without starting a new round.`);
              }
            };
            btn.onclick = finish;
            setWriteStatus("closed, not recorded");
            setWriteMsg(`<strong>Your ruling is in, the room is closed, and the record is not written yet.</strong> That is the last step only. Press <em>Write the record now</em>: it writes the record from the room's own state, and it does not start a new round, open a room, or need a second seat. It is safe to press again. (The page stopped with "${esc(why)}".)`);
            return;
          }
          // A public round never turns itself into a practice room. A practice record is a
          // different record in a different room, and choosing it is the player's call: at 17:00 on
          // 12 Dec this fallback opened a second room while the public one had already landed, and
          // the popup it produced was mistaken for a retry of the public open.
          writeStarted = false;
          btn.disabled = false;
          btn.textContent = "Join the round again";
          btn.onclick = go;
          setWriteStatus("not written");
          setWriteMsg(`The ${hourLabel(shared.roomId)} public round did not go through: ${esc(why)}. Nothing else was signed, and this page will not open a practice room on its own, because that is a different record and it is your choice to make. <a href="#" id="h-solo2">Play a solo practice round instead</a>`);
          const sl2 = $("h-solo2");
          if (sl2) sl2.onclick = (ev) => { ev.preventDefault(); state.shared = null; state.room.mode = "solo"; state.roomId = Date.now(); btn.textContent = "Write the practice record with this wallet"; btn.disabled = false; setWriteMsg("Solo room ready: the record it writes is marked practice on chain. Nothing has been signed yet."); };
          return;
        }
      }
      attempt = { mint: t.mint, roomId: state.roomId, player: wallet.connectedAddress() };
      const res = await wallet.runRuling({
        mint: t.mint,
        roomId: state.roomId,
        verdict,
        mode: state.room.mode,
        fragilityAtOpen: t.fragility === null ? 0 : t.fragility * 10,
        evidenceHash: t.evidence_hash || "",
        onStatus: (text) => setWriteStatus(walletStepText(text)),
      });
      paintWritten(res, isSolo || fellBack);
      return;
    } catch (e) {
      writeStarted = false;
      btn.disabled = false;
      if (e && e.code === "UNCONFIRMED") {
        btn.textContent = "Check the record before retrying";
        setWriteStatus("unknown");
        setWriteMsg(e.message);
        if (attempt) unresolvedRecord = { ...attempt, sig: e.sig || null };
        return;
      }
      btn.textContent = "Try again";
      setWriteStatus("not written");
      setWriteMsg((e && e.message ? e.message : String(e)) + " Nothing was recorded.");
    }
  };

  const writeLabel = isSolo ? "Write the practice record with this wallet" : "Write the record with this wallet";
  btn.textContent = wallet.connectedAddress() ? writeLabel : "Connect a devnet wallet";
  btn.onclick = go;
  // Kept so a later state can re-enable this control without losing what it does.
  btn.__write = go;
}

/* The moment after a pick, made unmistakable. The pick is local; the write is the next action and
   the only thing that puts it on chain; a stale case is explained rather than only flagged. */
function paintPickNextStep(t, isRug) {
  const word = isRug ? "RUG" : "REAL";
  const connected = !!wallet.connectedAddress();
  const wb = $("h-wconnect");
  if (wb) {
    wb.classList.add("nextstep");
    if (connected) { wb.textContent = `Write your ${word} ruling with this wallet`; wb.disabled = false; if (wb.__write) wb.onclick = wb.__write; }
  }
  const age = ageLine(t.fetched_at);
  const next = connected
    ? `Next: press <em>Write your ${word} ruling with this wallet</em>, the button below. Your wallet will ask you to approve one transaction, and that approval is the write: nothing is on chain until it lands, and this page says so when it does.`
    : `Next: connect a devnet wallet in this browser, then press the write button. Your wallet will ask you to approve one transaction, and that approval is the write: nothing is on chain until it lands.`;
  const staleMins = Number.isFinite(age.ms) ? Math.round(age.ms / 60000) : null;
  const stale = age.stale
    ? ` <span class="stalenote"><strong>This case's numbers come from a snapshot taken ${staleMins === null ? "some time ago" : staleMins.toLocaleString("en-US") + " minutes ago"}, not today.</strong> The score you just ruled on is the score of that snapshot, not of the token as it stands now. Your ruling is still your ruling about that snapshot, and the record stores the hash of the inputs it scored, so anyone can check exactly what you ruled on. It does not tell you what the token is worth today.</span>`
    : "";
  const prev = ($("h-wmsg") && $("h-wmsg").innerHTML) || "";
  setWriteMsg(`<strong>Your pick is ${word}, and it is not written yet.</strong> ${next}${stale}${prev ? ` <span class="prevnote">${prev}</span>` : ""}`);
}

function homeVerdict(verdict) {
  const t = state.tokens[state.index];
  const isRug = verdict === "rug";
  // The pick is the player's, and it is not a result until the chain has it. The stamp stays
  // neutral and says what it is; paintWritten turns it into the ruling only when a record exists.
  state.pick = isRug ? "rug" : "real";
  const stamp0 = $("h-stamp");
  if (stamp0) {
    stamp0.style.display = "";
    stamp0.className = "stamp pending";
    stamp0.innerHTML = `${isRug ? "Rug" : "Real"}<small>your pick \u00b7 not on chain yet</small>`;
  }
  $("h-match").textContent = `rule set reads ${t.fragility === null ? "not available" : t.fragility.toFixed(1)} \u00b7 you said ${isRug ? "RUG" : "REAL"} \u00b7 payload ${ageLine(t.fetched_at).text}`;
  const depth = t.exit_depth_usd != null ? "$" + Math.round(t.exit_depth_usd).toLocaleString("en-US") : "data not available";
  const conc = t.top10_holder_share != null ? (t.top10_holder_share * 100).toFixed(1) + "%" : "data not available";
  $("h-driver").textContent = `Most of the score: ${depth} to move the price down 30%. Second: the top 10 wallets hold ${conc}.`;
  // The screen should not end by telling a player they produced nothing: the result line says what
  // the round was. With no wallet nothing is written at all, and the line says that too.
  const practiceWord =
    state.room.mode === "solo"
      ? wallet.connectedAddress()
        ? " \u00b7 practice round"
        : " \u00b7 practice round in this browser, nothing written to devnet"
      : "";
  $("h-done").textContent = `${sym(t)} \u00b7 your call: ${isRug ? "RUG" : "REAL"}${practiceWord}`;
  // The pick is local until the write lands, and the write is a separate button. On 21 Dec the
  // operator picked RUG, the stamp said so, and then they sat waiting for a wallet prompt that
  // only comes from the write step, which nothing had named. paintPickNextStep runs after
  // wireWallet, so the sentence about the next action is the last word on the panel.
  const isRugPick = isRug;
  $("h-reclink").href = "/check/" + t.mint;
  // What this round actually was, so the closing screen carries the round instead of
  // empty space: the case, the call, the score it opened with, and the record.
  const setRs = (id, html) => { const el = $(id); if (el) el.innerHTML = html; };
  setRs("rs-case", `${sym(t)} \u00b7 room ${state.roomId} <span class="mono">${t.mint.slice(0, 4)}\u2026${t.mint.slice(-4)}</span>`);
  setRs("rs-ruling", `${isRug ? "RUG" : "REAL"}${state.room.mode === "solo" ? " \u00b7 practice, one real seat" : " \u00b7 one of two seats"}`);
  setRs("rs-frag", t.fragility === null ? "data not available" : `${t.fragility.toFixed(1)} / 100 \u00b7 recorded when the case opened`);
  setRs("rs-chain", "no transaction signed for this round yet");
  wallet.verdictAddress(t.mint, state.roomId)
    .then((a) => setRs("rs-chain", `no transaction signed yet \u00b7 verdict account <span class="mono">${a.slice(0, 8)}\u2026${a.slice(-6)}</span>`))
    .catch(() => {});
  homeSet(3);
  wireWallet(t, verdict)
    .then(() => paintPickNextStep(t, isRugPick))
    .catch(() => paintPickNextStep(t, isRugPick));
}

/* ── timer ───────────────────────────────────────────────── */
/* A newcomer's sixty seconds were being spent reading the card, the rail, the room panel and the
   provenance block, and the default outcome was "the window closed before you decided". So every
   solo practice round holds its clock until the player touches the page, and says so on the card.
   Every round, not the first of a session: NEXT CASE drops a player straight into the next round,
   which is exactly when they have stopped reading the interface and are trying to play. Practice
   only: a public room's window is set on chain when the second seat arrives, so its clock is the
   chain's and cannot be held here. */
function clockWaitsForFirstMove() {
  return state.room.mode === "solo" && !state.shared && !state.clockReleased;
}

function holdClockForFirstMove() {
  const paint = (left) => {
    const tEl = $("timer");
    if (tEl) { tEl.textContent = String(left).padStart(2, "0"); tEl.classList.remove("low"); }
    if ($("drain")) $("drain").style.width = "100%";
    if ($("clock-big")) $("clock-big").textContent = String(left).padStart(2, "0");
    if ($("hero-clock")) $("hero-clock").textContent = String(left).padStart(2, "0");
    if ($("hero-drain")) $("hero-drain").style.width = "100%";
  };
  paint(state.windowSeconds);
  $("btn-rug").disabled = false;
  $("btn-real").disabled = false;
  // The mode-aware note, not a fixed sentence: this hold used to overwrite it with copy that
  // promised a sixty-second window in every mode.
  paintRulingNote();
  const release = () => {
    document.removeEventListener("pointerdown", release, true);
    document.removeEventListener("keydown", release, true);
    document.removeEventListener("wheel", release, true);
    // The hold is over for this round only: startTimer() asks clockWaitsForFirstMove() again, so
    // without this flag releasing the hold would arm a fresh one and the clock would never run.
    state.clockReleased = true;
    paintRulingNote();
    paintRoundInstruction();
    paintWalletDoor();
    startTimer();
  };
  document.addEventListener("pointerdown", release, true);
  document.addEventListener("keydown", release, true);
  document.addEventListener("wheel", release, true);
}

function startTimer() {
  if (state.timerHandle) cancelAnimationFrame(state.timerHandle);
  const nextBtn = $("btn-next-timeout");
  if (nextBtn) nextBtn.classList.add("hidden");
  // A solo round has no window: the room is opened, seated and clocked by the vote itself in one
  // transaction, so a client countdown here would block the player with a clock the chain does not
  // have. The solo round waits for the vote and nothing on this page can close it.
  if (state.room.mode === "solo") {
    if ($("btn-rug")) $("btn-rug").disabled = false;
    if ($("btn-real")) $("btn-real").disabled = false;
    if ($("plate")) $("plate").classList.remove("closing-on");
    return;
  }
  if (clockWaitsForFirstMove()) { holdClockForFirstMove(); return; }
  state.endsAt = Date.now() + state.windowSeconds * 1000;
  const total = state.windowSeconds * 1000;
  const tick = () => {
    const ms = Math.max(0, state.endsAt - Date.now());
    const left = Math.ceil(ms / 1000);
    const tEl = $("timer");
    tEl.textContent = String(left).padStart(2, "0");
    tEl.classList.toggle("low", left <= 10);
    if (left <= 10 && left > 0) {
      // heartbeat quickens as the window closes: 0.63s at 10 left, 0.24s at 1 left
      tEl.style.setProperty("--beat", (0.18 + left * 0.045).toFixed(3) + "s");
      tEl.style.setProperty("--grow", (1 + (10 - left) * 0.011).toFixed(3));
    } else {
      tEl.style.removeProperty("--beat");
      tEl.style.removeProperty("--grow");
    }
    $("drain").style.width = ((ms / total) * 100).toFixed(1) + "%";
    const cb = $("clock-big");
    if (cb) cb.textContent = String(left).padStart(2, "0");
    const hc = $("hero-clock");
    if (hc) hc.textContent = String(left).padStart(2, "0");
    const hd = $("hero-drain");
    if (hd) hd.style.width = ((ms / total) * 100).toFixed(1) + "%";
    $("plate").classList.toggle("closing-on", left <= 10 && left > 0);
    const closed = left === 0;
    $("btn-rug").disabled = closed;
    $("btn-real").disabled = closed;
    if (closed) {
      $("ruling-note").textContent = "No ruling: the window closed before you decided. Nothing is written for this case.";
      const nb = $("btn-next-timeout");
      if (nb) nb.classList.remove("hidden");
      return;
    }
    state.timerHandle = requestAnimationFrame(tick);
  };
  tick();
}

function loadToken(i) {
  const pool = state.tokens.some((x) => x.fragility !== null) ? state.tokens.filter((x) => x.fragility !== null) : state.tokens;
  const t = pool[i % pool.length];
  state.index = i % pool.length;
  state.locked = false;
  $("token-name").textContent = sym(t);
  $("token-mint").textContent = t.mint.length > 16 ? t.mint.slice(0, 7) + "\u2026" + t.mint.slice(-6) : t.mint;
  $("token-mint").setAttribute("title", t.mint);
  if ($("token-flags")) $("token-flags").textContent = `${t.partial ? "partial score" : "five fields complete"} · ${t.flags.length ? t.flags.map(flagText).join(" · ") : "no flags"}`;
  if ($("tab-label")) $("tab-label").textContent = `Exhibit ${String.fromCharCode(65 + state.index)}`;
  // The kicker names the room this hour, which is a real account id derived from the hour, not a
  // 417 plus the featured token's position. That number read as a count of rounds played.
  paintKickerRoom();
  if ($("strip-clock")) $("strip-clock").textContent = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
  $("fields").innerHTML = renderFields(t);
  // The hero promises five facts, so the card shows all five: nothing is hidden behind a control.
  const trimmable = false;
  $("fields").classList.toggle("trim", trimmable);
  const moreBtn = $("btn-more");
  if (moreBtn) moreBtn.classList.toggle("hidden", !trimmable);
  renderFragility(t);
  $("btn-rug").disabled = false;
  $("btn-real").disabled = false;
  paintRulingNote();
  paintRoundInstruction();
  paintWalletDoor();
  if (!(isHomeFlow() && homeStep < 2)) startTimer();
}

/* ── reveal ──────────────────────────────────────────────── */
function reveal(verdict, dissentLine, done) {
  const el = $("reveal-word");
  el.className = "word " + verdict;
  el.innerHTML = `${verdict === "rug" ? "Rug" : "Real"}<small>the room rules</small><em class="diss">${dissentLine}</em>`;
  $("reveal").classList.add("on");
  setTimeout(() => {
    $("reveal").classList.remove("on");
    done();
  }, 900);
}

function ruling(verdict) {
  if (state.locked) return;
  state.locked = true;
  $("btn-rug").disabled = true;
  $("btn-real").disabled = true;
  const dissent = state.room.mode === "solo" ? "1 real seat · solo round · no second seat coming" : "waiting on the other seat";
  reveal(verdict, dissent, () => (isHomeFlow() ? homeVerdict(verdict) : renderVerdict(verdict)));
}

function renderVerdict(verdict) {
  const t = state.tokens[state.index];
  const isRug = verdict === "rug";
  const decisive = t.flags.includes("single_holder_over_15pct")
    ? "Top wallets hold too much of the supply"
    : t.sub.auth > 0
    ? "Mint authority is still live"
    : t.sub.depth >= 0.8
    ? "The exit is thin for the token's size"
    : "No flag survived the screen";

  $("v-token-strip").textContent = `${sym(t)} · ${t.partial ? "partial score" : "five fields complete"}`;
  $("v-clock").textContent = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
  $("v-stamp").className = "stamp " + (isRug ? "rug" : "real");
  $("v-stamp").innerHTML = `${isRug ? "Rug" : "Real"}<small>player's ruling</small>`;
  $("v-sharp").textContent = isRug ? decisive : `${sym(t)}: no flag survived the screen`;
  $("v-safe").textContent = isRug
    ? `The screen flagged this token on public data: fragility ${t.fragility === null ? "not available" : t.fragility.toFixed(1)}${t.partial ? " (partial)" : ""}. Your ruling is one assessment from that data, recorded on chain with the evidence hash.`
    : `Fragility ${t.fragility === null ? "not available" : t.fragility.toFixed(1)}${t.partial ? " (partial)" : ""}, no decisive flag. Your ruling is one assessment from public data, and closing the round signs it to a record on devnet from your wallet.`;
  $("v-links").innerHTML = `Explorer: <a class="mono" href="${EXPLORER(PROGRAM)}" target="_blank" rel="noopener">program ${PROGRAM.slice(0, 7)}…${PROGRAM.slice(-6)} on devnet</a> · evidence hash <span class="mono">${esc(t.evidence_hash).slice(0, 14)}…</span>`;
  $("v-disclaimer").textContent = DISCLAIMER;
  $("v-attrib").textContent =
    `The ruling is the player's and signed by their wallet. The flags are the screen's, from rule set ${ruleSetLabel(t.rule_set_version)} over CoinGecko, DexScreener, RugCheck and RPC data.`;

  $("v-result").textContent = isRug ? "RUG" : "REAL";
  $("v-split").textContent = state.room.mode === "solo" ? "1 seat · solo round · no second seat coming" : "1 of 2 seats · waiting";
  $("v-dissent").textContent = state.room.mode === "solo" ? "no dissent (one real seat)" : "pending";
  $("v-account").textContent = "case not drawn yet (read before the write)";
  $("v-frag").textContent = (t.fragility === null ? "data not available" : t.fragility.toFixed(1) + (t.partial ? " (partial)" : "")) + ` · payload ${ageLine(t.fetched_at).text}`;
  $("v-mode-note").textContent =
    "Practice round: one real seat, so the record it writes is marked practice on chain. The account line above is what the room account said before the write; the transactions are reported below once the write lands.";

  $("v-dissent-story").innerHTML = `<strong>Dissent needs two real seats.</strong> This round filled one of the room's two seats and simulated none, so there is nothing to split. On a real room the record carries each seat's vote, the split and the dissent count, and the room page names which seat went the other way.`;


  show("verdict");
}

/* ── record reader (paste an account) ────────────────────── */
/* Archived payloads. data/payloads/<hash>.json holds the snapshot a record was written with,
   addressed by the hash the chain stores. A refresh replaces data/tokens.json, so without this
   an older room would lose the one comparison a reader can check by hand. One fetch per hash
   per page; a miss is cached too, so a missing archive is not asked for twice. */
const archiveCache = new Map();
async function archivedPayload(hash) {
  if (!hash) return null;
  if (archiveCache.has(hash)) return archiveCache.get(hash);
  let out = null;
  try {
    const res = await fetch(`/data/payloads/${hash}.json`, { cache: "no-store" });
    if (res.ok) out = await res.json();
  } catch (e) {
    out = null;
  }
  archiveCache.set(hash, out);
  return out;
}

async function readRecord(address) {
  const status = $("check-status");
  const box = $("check-result");
  status.textContent = "reading " + address.slice(0, 8) + "… from devnet";
  box.innerHTML = "";
  try {
    const acc = await fetchAccount(address.trim());
    if (!acc) {
      status.textContent = "no account at that address on devnet";
      return;
    }
    // The RPC answers base64 text. Decoding that text is what turns it into the account's
    // bytes; passing the text itself here is what made every paste read as "not a record".
    if (!Array.isArray(acc.data)) {
      status.textContent = "the cluster answered in a format this page did not ask for, so nothing was decoded";
      return;
    }
    const rec = accountFromBase64(acc.data[0]);
    if (rec.kind === "pre_redeploy") {
      status.textContent = `account is ${rec.bytes} bytes: a layout this build does not decode. It reads verdict accounts of 228 bytes and the 212 byte ones written before the disclaimer grew, and labels anything else instead of guessing at its fields.`;
      return;
    }
    if (rec.kind === "unknown") {
      status.textContent = `account is ${rec.bytes} bytes, which is not a room (518) or a verdict (228)`;
      return;
    }
    // A record whose evidence hash is a placeholder was written during testing. This build does
    // not publish it as a result and does not print the hash, on any page that reads an account.
    if (placeholderHashPrefix(rec.evidence_hash) !== null) {
      box.innerHTML = `<div class="rechead">This account is not published by this build</div>
        <div class="note">${esc(address.trim())} is a ${esc(rec.kind)} account on devnet, but its evidence hash is a placeholder written during testing. This build does not print that hash and does not render the account as a result: no verdict, no vote and no number from it is shown here.</div>`;
      status.textContent = "not published by this build";
      return;
    }
    // Both kinds carry an evidence hash, and the room page looks the archived snapshot up for a
    // room account too. Doing it only for verdicts is why this page said "no snapshot archived"
    // for a room whose snapshot the room page links.
    const archived = await archivedPayload(rec.evidence_hash);
    box.innerHTML = recordHtml(rec, address.trim(), archived);
    status.textContent = `decoded ${rec.bytes} bytes from devnet at ${new Date().toISOString().slice(0, 19).replace("T", " ")} UTC`;
  } catch (e) {
    console.error("account read failed", e);
    status.textContent =
      "This address could not be read as a room or verdict account. It may not be an account from this program, or the cluster may not have answered. Nothing is shown rather than a guess.";
  }
}

function recordHtml(rec, address, archived) {
  // The room page's rule: the nonce and proof hash are written on the room account, so the drawn
  // state is read from the hash on either kind of account, never from the account type.
  const drawn = rec.draw_proof_hash !== "0".repeat(64);
  const drawBadge = drawn
    ? '<span class="badge drawn">draw recorded (nonce)</span>'
    : '<span class="badge nodraw">no draw record</span>';
  const score = scoreAtOpen(rec.fragility_at_open);
  const rows = [];
  rows.push(kv("account type", rec.kind));
  rows.push(kv("size", rec.bytes + " bytes"));
  rows.push(kv("mint", `<span class="mono">${rec.mint.slice(0, 10)}…${rec.mint.slice(-4)}</span>`));
  rows.push(kv("room id", rec.room_id));
  rows.push(kv("mode", MODE_NAMES[rec.mode] || rec.mode));
  if (rec.kind === "verdict") {
    rows.push(kv("players", rec.player_count));
    rows.push(kv("votes", `${rec.rug_votes} rug / ${rec.real_votes} real`));
    rows.push(kv("split", (rec.split_bps / 100).toFixed(2) + "% dissent"));
    rows.push(kv("dissent", rec.dissent));
    rows.push(kv("simulated seats", rec.simulated_seats));
    rows.push(kv("closed at", Number(rec.closed_at) ? new Date(rec.closed_at * 1000).toISOString() : "not closed"));
    // A room account does not carry rule set version: it is a verdict field, and printing it on a
    // room read "undefined" beside rows that all name their byte.
    rows.push(kv("rule set version", rec.rule_set_version));
  } else {
    rows.push(kv("state", roomIsOver(rec) && Number(rec.state) < 2 ? closedWord(rec) : STATE_NAMES[rec.state] || rec.state));
    rows.push(kv("seat cap", rec.seat_cap));
    rows.push(kv("seats filled", `${rec.seats.length} of ${rec.seat_cap} \u00b7 ${seatComposition(rec.seats)}`));
    rows.push(kv("window", windowText(rec.window_start, rec.window_end)));
    rows.push(kv("seat votes", rec.seats.map((s) => VOTE_NAMES[s.verdict] || s.verdict).join(", ") || "none yet"));
    rows.push(kv("draw nonce", rec.draw_nonce));
  }
  rows.push(
    kv(
      "fragility at open",
      score.value === null ? `${score.reason} (stored ${rec.fragility_at_open})` : score.value.toFixed(1) + ` <span class="mono">(u16 ${rec.fragility_at_open}, tenths)</span>`
    )
  );
  rows.push(kv("evidence hash", `<span class="mono">${rec.evidence_hash.slice(0, 20)}…</span>`));
  rows.push(kv("draw proof hash", rec.draw_proof_hash === "0".repeat(64) ? "all zeroes" : `<span class="mono">${rec.draw_proof_hash.slice(0, 20)}…</span>`));

  const disc =
    rec.kind === "verdict"
      ? `<div class="disc-onchain">${rec.disclaimer}</div><div class="note">The disclaimer above is the text stored in the account, not text this page supplies.</div>`
      : `<div class="note">A room account carries the score and hash the room opened with; the disclaimer lives in the verdict account written at close.</div>`;

  // The comparison this page used to only recommend. A verdict account stores a hash of the
  // evidence payload; this build holds a payload per mint with the hash recorded for it. When
  // both exist they are compared here and the result is printed. When there is no payload in
  // this build, the page says the comparison was not made rather than implying it was.
  let hashCheck = "";
  {
    const payload = state.tokens.find((x) => x.mint === rec.mint) || null;
    // The room page prints this comparison for a room account too, so this page does the same
    // instead of holding the note back to verdicts only.
    const note = archiveNote({ storedHash: rec.evidence_hash, current: payload, archived });
    if (note) hashCheck = `<div class="note">${note}</div>`;
    hashCheck += archiveStatus({ storedHash: rec.evidence_hash, current: payload, archived });
    hashCheck += recomputeNote({ archived, storedScore: typeof rec.fragility_at_open === "number" ? rec.fragility_at_open / 10 : null });
  }

  return `<div class="rechead">${rec.kind} record ${drawBadge}</div>
    <div class="recrec">${rows.join("")}</div>
    ${disc}
    ${hashCheck}
    <div class="note">Explorer: <a class="mono" href="${EXPLORER(address)}" target="_blank" rel="noopener">${address.slice(0, 10)}… on devnet</a></div>`;
}

/* ── shareable token page: /check/<mint> ─────────────────── */
// The record leads. The payload explains the number behind it, and an empty page is
// only printed when the verdict, the rooms and the payload are all absent.
//
// Both blocks are read from devnet when the page opens. The build index is not used here:
// a verdict written after the last deploy would then be missing, and the page would print
// an older verdict as the latest one. If the read fails, the page says the read failed and
// shows no verdict at all, because a stale one shown as current is worse than none.
async function renderTokenCheck(mint) {
  $("tc-mint").textContent = mint;
  $("tc-record").innerHTML = `<div class="note">reading the program accounts from devnet…</div>`;
  const t = state.tokens.find((x) => x.mint === mint) || null;

  let rooms = [];
  let verdicts = [];
  let readAt = null;
  let readError = null;
  try {
    const { rooms: roomAccs, verdicts: verdictAccs } = await loadRoomsAndVerdicts();
    readAt = new Date().toISOString();
    rooms = roomAccs.filter((a) => a.rec.mint === mint).map((a) => ({ ...a.rec, address: a.address }));
    verdicts = verdictAccs.filter((a) => a.rec.mint === mint).map((a) => ({ ...a.rec, address: a.address }));
  } catch (e) {
    readError = String((e && e.message) || e).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  const rec = readError ? "" : recordBlock({ mint, verdicts, rooms, roomsAt: readAt, verdictAt: readAt });
  const recBox = $("tc-record");
  const payloadCard = $("tc-payload-card");
  const payloadBox = $("tc-body");
  if (readError) {
    recBox.innerHTML = failLine("The program accounts on devnet", readError);
  } else {
    recBox.innerHTML =
      rec ||
      (t
        ? `<div class="note norecord">No verdict account and no room account for this mint in the read just now, at ${readAt}. A record is written when its room closes, at a fixed address derived from the mint and the room number, so it can be named before the ruling exists.</div>`
        : emptyBlock({ mint }));
  }
  payloadCard.classList.toggle("hidden", !t);
  payloadBox.innerHTML = "";
  if (t) {
    const partial = t.partial;
    const age = ageLine(t.fetched_at);
    payloadBox.innerHTML = `
      <div class="rechead">${sym(t)} · ${partial ? "partial score" : "five fields complete"} <span class="badge ${partial ? "nodraw" : "drawn"}">${partial ? "partial, not ranked" : "full score"}</span> <span class="badge ${age.stale ? "nodraw" : "drawn"}">${age.stale ? "payload stale" : "payload current"}</span></div>
      <div class="mono" style="font-size:11.5px;color:var(--grey2);margin-bottom:12px">${t.mint}</div>
      <div class="scoreline"><span class="scorenum ${partial ? "partial" : ""}">${t.fragility === null ? "n/a" : t.fragility.toFixed(1)}</span>
        <span class="scorenote">fragility at snapshot time · higher is easier to break<br>score window: one hour (txns.h1) · five-minute flow is context only<br>computed ${t.fetched_at} · ${age.text}</span></div>
      ${renderFields(t)}
      <div class="rechead" style="margin-top:20px">CoinGecko inputs behind this score</div>
      ${coingeckoPanel(t)}
      <div class="note" style="margin-top:14px">Evidence hash <span class="mono">${t.evidence_hash}</span><br>
        Rule set <span class="mono">${ruleSetLabel(t.rule_set_version)}</span> · fee table <span class="mono">${t.fee_table_version}</span> · fetched <span class="mono">${t.fetched_at}</span></div>
      <div class="note">Network: <strong>devnet</strong> · program <a class="mono" href="${EXPLORER(PROGRAM)}" target="_blank" rel="noopener">${PROGRAM.slice(0, 10)}…</a> · no wallet needed to read this page.</div>
      <div class="disclaimer">${DISCLAIMER}</div>`;
  }
}

/* The verdict address is derived from the mint and the room number, in either layout. */
async function legacyVerdictFor(mint, roomId) {
  try {
    const { PublicKey } = await import("/vendor/web3.js");
    const id = new Uint8Array(8);
    new DataView(id.buffer).setBigUint64(0, BigInt(roomId), true);
    const [pda] = PublicKey.findProgramAddressSync([new TextEncoder().encode("verdict"), new PublicKey(mint).toBytes(), id], new PublicKey(PROGRAM));
    const acc = await fetchAccount(pda.toBase58());
    if (!acc || !Array.isArray(acc.data)) return null;
    const bytes = atob(acc.data[0]).length;
    return bytes === 228 ? null : { address: pda.toBase58(), bytes };
  } catch (e) {
    return null;
  }
}

/* ── player page: /player/<address> ─────────────────────── */
// Every seat one address took, read from the program's room accounts. The room account is the
// only place a vote is stored, so this page reads all of them and picks the seats that carry
// this key. It prints the vote byte and the time, and never a reason: the program has none.
async function renderPlayerPage(address) {
  const box = $("pp-body");
  const ppAddr = $("pp-addr");
  ppAddr.textContent = address;
  box.innerHTML = `<div class="note">reading the program accounts from devnet…</div>`;
  let rooms;
  let verdicts;
  try {
    ({ rooms, verdicts } = await loadRoomsAndVerdicts());
  } catch (e) {
    box.innerHTML = failLine("The program accounts on devnet", String((e && e.message) || e));
    return;
  }
  const mine = [];
  for (const r of rooms) {
    for (let i = 0; i < (r.rec.seats || []).length; i++) {
      const seat = r.rec.seats[i];
      if (seat.player !== address) continue;
      const verdict = verdicts.find((v) => v.rec.room_id === r.rec.room_id && v.rec.mint === r.rec.mint) || null;
      mine.push({ room: r.rec, seat, seatNo: i + 1, verdict });
    }
  }
  mine.sort((a, b) => Number(b.seat.submitted_at) - Number(a.seat.submitted_at));
  const voteName = (v) => VOTE_NAMES[v] || "no vote";
  const rug = mine.filter((m) => m.seat.verdict === 1).length;
  const real = mine.filter((m) => m.seat.verdict === 2).length;
  const stillOpen = mine.filter((m) => !m.verdict && !roomIsOver(m.room)).length;
  const closedNotRecorded = mine.filter((m) => !m.verdict && m.room.state >= 2).length;

  if (!mine.length) {
    box.innerHTML = `<div class="rechead">No seat carries this address</div>
      <div class="note">Read ${rooms.length} room accounts from devnet and none of their seats carries this key. Nothing is shown rather than a guessed record. An address that has never sat in a room on this program has no record here.</div>`;
    return;
  }
  // The window printed in the same compact shape as the submitted time beside it, so the two can
  // be read against each other without a second format to decode.
  const winText = (start, end) => {
    const f = (t) => (Number(t) ? new Date(Number(t) * 1000).toISOString().slice(5, 19).replace("T", " ") : "—");
    if (!Number(start) && !Number(end)) return "not started";
    return `${f(start)} \u2192 ${f(end)}`;
  };
  const rows = mine
    .map((m) => {
      const symText = (state.tokens.find((t) => t.mint === m.room.mint) || {}).symbol || m.room.mint.slice(0, 6);
      const recordText = m.verdict
        ? `recorded ${m.verdict.rec.rug_votes}/${m.verdict.rec.real_votes}`
        : roomIsOver(m.room)
        ? "no record"
        : "open";
      const when = Number(m.seat.submitted_at)
        ? new Date(Number(m.seat.submitted_at) * 1000)
            .toISOString()
            .slice(5, 19)
            .replace("T", " ")
        : "—";
      return `<tr><td>${symText}</td><td class="mono"><a href="/room/${m.room.mint}/${m.room.room_id}">${m.room.room_id}</a></td><td style="white-space:nowrap">${voteName(
        m.seat.verdict
      )}${m.seat.simulated ? " sim" : ""}</td><td class="src" style="white-space:nowrap">${when}</td><td class="src">${winText(m.room.window_start, m.room.window_end)}</td><td style="white-space:nowrap">${recordText}</td></tr>`;
    })
    .join("");
  box.innerHTML = `<div class="rechead">${mine.length} seat(s) in ${rooms.length} room accounts <span class="badge drawn">read just now</span></div>
    <div class="recrow"><span>votes cast</span><span>${rug + real}</span></div>
    <div class="recrow"><span>rug</span><span>${rug}</span></div>
    <div class="recrow"><span>real</span><span>${real}</span></div>
    <div class="recrow"><span>rooms still open</span><span>${stillOpen}</span></div>
    <div class="recrow"><span>rooms closed, not recorded</span><span>${closedNotRecorded}</span></div>
    <div class="h2" style="margin-top:22px">Seats<span>newest first</span></div>
    <table class="sourcetable seats" style="font-size:12px"><thead><tr><th>token</th><th>room</th><th>vote</th><th>submitted</th><th>room window</th><th>record</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="note">Each row comes from that room account's seat table (8 seats of 42 bytes) and the matching verdict account, if one exists. A vote is a byte: ${VOTE_NAMES[1]} or ${VOTE_NAMES[2]}. The program does not store why. Times are UTC. The room window is the sixty seconds that room account opened for its round, so the submitted time can be read against it: a vote inside that window was cast before the outcome could be known.</div>`;
}

/* ── permanent room page: /room/<mint>/<room_id> ─────────── */
function mintAssetPanel(roomAddress, recordAddress, rec) {
  // Every closed record can be minted, including a practice record written by one seat. The asset
  // says which one it is: nothing is hidden and nothing is renamed.
  if (!rec) return "";
  const practice = rec.player_count < 2;
  return `<div class="rechead" style="margin-top:22px">This ${practice ? "practice record" : "ruling"} as an asset</div>
    ${practice ? `<div class="note" style="margin-top:6px">One seat wrote this record and no second seat voted on it, so it is a practice record. The asset carries that word, not the word public, and it points at this record like any other.</div>` : ""}
    <div class="note" style="margin-top:6px">A devnet NFT in your own wallet that points at this record. It does not copy the record: its name, symbol and URI come from <span class="mono">/api/asset</span>, which reads this room and this record each time it is asked. One token, decimals 0, supply fixed at one, and the mint authority is gone once it is minted, so no second copy can be made from that mint.</div>
    <div class="note">Your wallet pays at most ${(wallet.ASSET_COST_LAMPORTS / 1e9).toFixed(4)} devnet SOL to mint this, which is the figure the balance check on this page uses. Measured on devnet it was 0.013579, for the four accounts it creates (mint 0.000541, token account 0.000754, edition 0.000381, metadata 0.011893) plus a 0.00001 fee; most of it is the 0.01 SOL the Metaplex program adds to the metadata account. The faucet on this site sends 0.03 devnet SOL to an address once. Devnet only: worth nothing, and not a claim about any token.</div>
    <div class="note">The collection is <a class="mono" href="${EXPLORER(COLLECTION_MINT)}" target="_blank" rel="noopener">${COLLECTION_MINT.slice(0, 10)}…</a>. The asset names the collection, but the collection has not confirmed it: confirming needs the collection's own key to sign, and that key is not in your browser. What you can check yourself once it is minted: the asset's metadata account names that collection address and carries a 0 in the confirmed flag beside it, and the collection's own account shows the project's devnet key as its update authority, not yours. <a class="mono" href="/collection/">Every ruling asset in the collection</a>.</div>
    <div class="rowbtns" style="margin-top:10px">
      <button class="btn smallbtn" id="btn-mint-connect" style="background:var(--ink);color:var(--paper);box-shadow:0 6px 0 #000">Connect a devnet wallet</button>
      <button class="btn smallbtn" id="btn-mint-asset" style="background:var(--ink);color:var(--paper);box-shadow:0 6px 0 #000">Mint it to my wallet</button>
      <span class="note" id="mint-asset-status" style="margin:0">nothing has been signed</span>
    </div>
    <div id="mint-asset-result" style="margin-top:10px"></div>`;
}

function wireMintAsset(roomAddress, recordAddress, rec) {
  const btn = $("btn-mint-asset");
  if (!btn || !recordAddress || !rec) return;
  const status = $("mint-asset-status");
  const out = $("mint-asset-result");
  // This page is reached by a full page load, so a wallet connected on another page arrives
  // here as "detected", not connected, and nothing on this page could connect it. The mint asks
  // for a connected wallet, so the page carries the same connect step the rest of the site uses.
  const connectBtn = $("btn-mint-connect");
  if (connectBtn) {
    if (wallet.confirmedAddress()) {
      connectBtn.style.display = "none";
    } else {
      connectBtn.onclick = async () => {
        connectBtn.disabled = true;
        status.textContent = "connecting\u2026";
        const res = await connectOnly();
        connectBtn.disabled = false;
        if (!res.ok) {
          status.textContent = res.why;
          return;
        }
        connectBtn.style.display = "none";
        paintWalletState();
        const who = String(res.who || "");
        status.textContent = `connected ${who.slice(0, 4)}\u2026${who.slice(-4)} \u00b7 nothing has been signed`;
      };
    }
  }
  // Set only by an outcome the page could not settle. While it is set, no second signature is
  // asked for until the chain has been asked what happened to the first.
  let unresolved = null;
  btn.onclick = async () => {
    btn.disabled = true;
    out.innerHTML = "";
    const say = (t) => { status.textContent = t; };
    if (unresolved) {
      say("checking what the chain says about the last attempt");
      let seen;
      try {
        seen = await wallet.mintOutcome(unresolved);
      } catch (e) {
        status.textContent = "unknown";
        out.innerHTML = `<div class="note"><strong>Still unknown.</strong> The chain could not be read (${esc((e && e.message) || String(e))}), so nothing was signed and no second asset can have been created.</div>`;
        btn.disabled = false;
        return;
      }
      if (seen.state === "landed" || seen.state === "landed-failed") {
        unresolved = null;
        status.textContent = "minted";
        out.innerHTML = `<div class="note"><strong>The earlier attempt did land.</strong> The asset is at <a class="mono" href="${EXPLORER(seen.mint)}" target="_blank" rel="noopener">${seen.mint}</a>, so nothing was signed a second time and no duplicate exists.</div>`;
        btn.disabled = true;
        btn.textContent = "Minted";
        return;
      }
      if (seen.state === "unknown") {
        status.textContent = "unknown";
        out.innerHTML = `<div class="note"><strong>Still unknown.</strong> The chain answered neither the transaction nor the mint, and it did not answer cleanly, so this page will not sign again until it can. Reload the page and check the wallet before retrying.</div>`;
        btn.disabled = false;
        return;
      }
      say("the chain shows neither the transaction nor the mint, so a fresh attempt cannot duplicate it");
      unresolved = null;
    }
    try {
      const res = await wallet.mintAsset({ room: roomAddress, record: recordAddress, onStatus: say });
      status.textContent = "minted";
      out.innerHTML = `<div class="note"><strong>Minted.</strong> The asset is at <a class="mono" href="${EXPLORER(res.mint)}" target="_blank" rel="noopener">${res.mint}</a>, held in <a class="mono" href="${EXPLORER(res.tokenAccount)}" target="_blank" rel="noopener">${res.tokenAccount.slice(0, 10)}…</a>, minted by <a class="mono" href="https://explorer.solana.com/tx/${res.signature}?cluster=devnet" target="_blank" rel="noopener">${res.signature.slice(0, 10)}…</a>.</div>
        <div class="note">What it says is what the record says: <a class="mono" href="/api/asset?room=${roomAddress}&record=${recordAddress}" target="_blank" rel="noopener">the URI this asset points at</a>. Nothing here is a price, a score or a promise. Its collection membership is recorded, not verified, for the reason above: <a class="mono" href="/collection/">see it read back from chain</a>.</div>`;
    } catch (e) {
      const unknown = e && e.code === "UNCONFIRMED";
      if (unknown && e.sig && e.mint) unresolved = { sig: e.sig, mint: e.mint };
      status.textContent = unknown ? "unknown" : "nothing was minted";
      out.innerHTML = unknown
        ? `<div class="note"><strong>Unknown whether it minted.</strong> ${esc(e.message)}</div>`
        : `<div class="note">${esc((e && e.message) || String(e))}</div>`;
      const noWallet = /no wallet in this browser/i.test(String((e && e.message) || ""));
      btn.disabled = noWallet;
      btn.textContent = noWallet
        ? "Mint it to my wallet"
        : unknown
          ? "Check the wallet before trying again"
          : "Try again";
    }
  };
}

async function renderRoomPage(mint, roomId) {
  const box = $("rr-body");
  $("rr-title").textContent = `Room ${roomId}`;
  $("rr-mint").textContent = mint;
  box.innerHTML = `<div class="note">reading the program accounts from devnet… this is a cold read of every room and verdict account on the program, so it takes a few seconds. Nothing is wrong with the page, and the stamp below is written from what this read returns.</div>`;
  try {
    const { rooms, verdicts } = await loadRoomsAndVerdicts();
    const room = rooms.find((r) => r.rec.mint === mint && r.rec.room_id === String(roomId));
    if (!room) {
      // A room exists only once someone opens it by joining, so a link to a room nobody opened
      // has nothing to read. The visitor the public round is for arrives exactly this way, so
      // this state offers the join for the room that is open now, and says what it needs first.
      const h = currentHour();
      const openNow = h.bucket === Number(roomId);
      const door = walletDoorSentence();
      box.innerHTML = `<div class="rechead">No room with that id and mint</div>
        <div class="note">Read ${rooms.length} room accounts from devnet and none carries this mint with room id ${esc(roomId)}. Nothing is shown rather than a guessed room.</div>
        <div class="note">A room is opened by the first player who joins it, so a link to a room nobody opened has nothing to show. The room open now is <strong>${esc(String(h.bucket))}</strong>, the ${esc(hourLabel(h.bucket))} round, case <strong>${esc(hourCaseName(h))}</strong>.${openNow ? " That is the room in this address: it has not been opened yet." : ""}</div>
        <div class="rulingwrap" style="margin-top:14px"><button class="btn" id="rr-join" style="min-width:0;padding:14px 18px;font-size:19px">Join room ${esc(String(h.bucket))} \u00b7 ${esc(hourCaseName(h))}</button></div>
        <div class="note" id="rr-join-note">Joining takes one of the room's two seats and opens it if it is not open yet. The other seat is a person's: a public round needs two people, and nobody sits there for you. If you are alone in the room the round waits, and a solo practice record is the other way in. <a href="/replay/">The replay page</a> walks through a real two-person round.${door ? " " + door : ""}</div>`;
      const jb = $("rr-join");
      if (jb) jb.onclick = () => { if (startPublicJoin) startPublicJoin(); };
      return;
    }
    const verdict = verdicts.find((v) => v.rec.room_id === String(roomId) && v.rec.mint === mint);
    const r = room.rec;
    // Same rule as the record reader: a room whose evidence hash is a placeholder was written
    // during testing, so this build does not render it as a result and does not print the hash.
    if (placeholderHashPrefix(r.evidence_hash) !== null) {
      box.innerHTML = `<div class="rechead">Room ${esc(String(r.room_id))} is not published by this build</div>
        <div class="note">This room account is on chain at <span class="mono">${esc(room.address)}</span>, but its evidence hash is a placeholder written during testing. This build does not print that hash and does not render the room as a result: no verdict, no vote and no number from it is shown here.</div>`;
      return;
    }
    const open = scoreAtOpen(r.fragility_at_open);
    const drawn = r.draw_proof_hash !== "0".repeat(64);
    const payload = state.tokens.find((x) => x.mint === mint);
    const hashMatches = payload && payload.evidence_hash === r.evidence_hash;
    const archived = await archivedPayload(r.evidence_hash);
    // A recorded room with no 228-byte verdict may still own a verdict in the pre-redeploy
    // layout at the same address. It is labelled, never decoded, and never stamped Real.
    let legacy = null;
    if (!verdict && r.state === 3) legacy = await legacyVerdictFor(mint, roomId);
    const pending = !verdict && !roomIsOver(r);
    // Three different situations used to share one "pending" sentence, and that sentence talked
    // about delegation, which was wrong for a room that was simply never finished. Each state now
    // says what is actually true of this room.
    const nowSec = Math.floor(Date.now() / 1000);
    const votesIn = (r.seats || []).filter((x) => x && (x.verdict === 1 || x.verdict === 2)).length;
    const windowGone = !!(r.window_end && nowSec > r.window_end + 5);
    const stateWord = roomIsOver(r) && Number(r.state) < 2 ? closedWord(r) : r.state === 0 ? "open" : r.state === 1 ? "live" : r.state === 2 ? "closing" : r.state === 3 ? "recorded" : `state ${r.state}`;
    const roomStateNote = verdict || r.state === 3
      ? ""
      : r.state === 0
        ? `<div class="note"><strong>Open, no record yet.</strong> The round has not started: it needs a second seat, and the clock starts when that seat arrives. Nothing has been written for this room.${Number(r.room_id) + 1 < Math.floor(Date.now() / 3600000) ? ` Its hour is over and nobody joined, so it will never start. The host can <a href="#" id="rr-reclaim">reclaim it</a>: the room is handed back from the rollup if it was delegated, the empty account is closed, and its rent returns to the host.` : ""}</div>`
        : windowGone && votesIn === 0
          ? `<div class="note"><strong>Closed with no votes.</strong> The window closed at ${new Date(r.window_end * 1000).toISOString()} and no seat voted in it, so this room has no record and nothing was written for it. That is the outcome here, not a missing read, and it is not a delegated room.</div>`
          : windowGone
            ? `<div class="note"><strong>Closed, record not written yet.</strong> The window closed at ${new Date(r.window_end * 1000).toISOString()} with ${votesIn} seat${votesIn === 1 ? "" : "s"} voted, and no verdict account exists yet. The record is written when a seated wallet sends it.</div>`
            : `<div class="note"><strong>Live, window still open.</strong> The window closes at ${new Date(r.window_end * 1000).toISOString()}; the record is written after that.</div>`;
    const noVerdict = !verdict && !pending;
    const isRug = verdict ? verdict.rec.rug_votes > verdict.rec.real_votes : null;
    const tie = verdict ? verdict.rec.split_bps === 5000 : false;

    // Now, side by side with at-open: only if the payload we hold is the one the room used.
    const nowScore = hashMatches && payload ? payload.fragility : null;
    const nowAge = payload ? ageLine(payload.fetched_at) : null;

    const composition = seatComposition(r.seats);
    const seatLine = `${r.seats.length} seat${r.seats.length === 1 ? "" : "s"} \u00b7 ${composition}`;
    const rows = [
      ["room account", `<a class="mono" href="https://explorer.solana.com/address/${esc(room.address)}?cluster=devnet" target="_blank" rel="noopener">${esc(room.address)}</a>`, "the account this page read"],
      ["state", `${stateWord}${roomIsOver(r) && Number(r.state) < 2 ? " (window closed, state byte still " + r.state + ")" : ""}`, roomByte("state")],
      ["mode", MODE_NAMES[r.mode] || r.mode, roomByte("mode")],
      ["seat cap", r.seat_cap, roomByte("seat_cap")],
      ["seats filled", `${r.seats.length} (${r.seats.filter((s) => s.simulated).length} simulated)`, `${roomByte("seats")}, 8 seats of 42 bytes`],
      ["window", windowText(r.window_start, r.window_end), roomBytes("window_start", "window_end")],
      ["fragility at open", open.value === null ? `${open.reason} (stored ${r.fragility_at_open})` : open.value.toFixed(1), roomByte("fragility_at_open")],
      // Three states, each said plainly. A live number only when the live payload is the one the
      // record committed to; otherwise the archived snapshot the record's hash points at, named
      // as an archive and never as a live read; otherwise nothing.
      ["fragility now",
        hashMatches
          ? `${nowScore === null ? "data not available" : nowScore.toFixed(1)} <span class="mono">(${nowAge.text})</span>`
          : archived && archived.fragility != null
            ? `not live: the snapshot this record's hash points at reads <span class="mono">${archived.fragility.toFixed(1)}</span> <span class="mono">(captured ${ageLine(archived.fetched_at).text})</span>`
            : "not shown: this build holds neither a live payload nor an archived snapshot for the room's hash",
        hashMatches
          ? "token payload, same evidence hash"
          : archived
            ? `archived snapshot <span class="mono">/data/payloads/${r.evidence_hash.slice(0, 12)}\u2026.json</span>, the one this record committed to`
            : "no matching payload"],
      ["evidence hash", `<span class="mono">${r.evidence_hash.slice(0, 24)}…</span>`, roomByte("evidence_hash")],
      ["case", drawn ? "draw recorded (nonce)" : "no draw record on chain (the case is still this hour's case)", `${roomByte("draw_nonce")} (${r.draw_nonce})`],
      ["draw proof hash", r.draw_proof_hash === "0".repeat(64) ? "all zeroes" : `<span class="mono">${r.draw_proof_hash.slice(0, 24)}…</span>`, roomByte("draw_proof_hash")],
    ];
    const vRows = verdict
      ? [
          ["verdict account", `<a class="mono" href="https://explorer.solana.com/address/${esc(verdict.address)}?cluster=devnet" target="_blank" rel="noopener">${esc(verdict.address)}</a>`, "the account this page read"],
          ["result", tie ? "the room split" : `${verdict.rec.rug_votes} rug / ${verdict.rec.real_votes} real`, `${verdictByte("rug_votes")} and ${verdictByte("real_votes")}`],
          ["split", (verdict.rec.split_bps / 100).toFixed(2) + "%", verdictByte("split_bps")],
          ["dissent", verdict.rec.dissent, verdictByte("dissent")],
          ["seats", verdict.rec.seats.map((s) => VOTE_NAMES[s] || s).join(", "), verdictByte("seats")],
          ["simulated seats", verdict.rec.simulated_seats, verdictByte("simulated_seats")],
          ["closed at", Number(verdict.rec.closed_at) ? new Date(verdict.rec.closed_at * 1000).toISOString() : "not closed", verdictByte("closed_at")],
          ["fragility at open", open.value === null ? `${open.reason} (stored ${verdict.rec.fragility_at_open})` : open.value.toFixed(1), verdictByte("fragility_at_open")],
          ["disclaimer", `${verdict.rec.disclaimer.length} characters`, verdictByte("disclaimer")],
        ]
      : [];

    let dissentHtml = "";
    if (verdict) {
      const winner = verdict.rec.rug_votes === verdict.rec.real_votes ? null : verdict.rec.rug_votes > verdict.rec.real_votes ? 1 : 2;
      const against = winner === null ? verdict.rec.seats.map((v, i) => ({ v, i })).filter((x) => x.v !== 0) : verdict.rec.seats.map((v, i) => ({ v, i })).filter((x) => x.v !== 0 && x.v !== winner);
      const roomSeat = (i) => r.seats[i] || null;
      const signal = await signalTagFor(verdict.address);
      dissentHtml = `<div class="rechead" style="margin-top:22px">Dissent <span class="badge ${tie ? "nodraw" : "drawn"}">${tie ? "the room split" : `${verdict.rec.dissent} against`}</span></div>
        <div class="note">${tie ? `The room split: ${verdict.rec.rug_votes} rug and ${verdict.rec.real_votes} real, split_bps ${verdict.rec.split_bps}. No winner is shown for a tie.` : `${against.length} seat(s) voted against the result.`}</div>
        <table class="sourcetable"><thead><tr><th>seat</th><th>vote</th><th>player</th><th>submitted</th></tr></thead><tbody>
        ${against.map(({ v, i }) => {
          const st = roomSeat(i);
          return `<tr><td>${i + 1}</td><td>${VOTE_NAMES[v]}</td><td class="mono">${st ? `<a class="plink" href="/player/${st.player}">${st.player.slice(0, 8)}…</a>` : "not in the room account"}</td><td class="src">${st ? new Date(st.submitted_at * 1000).toISOString() : "—"}</td></tr>`;
        }).join("")}
        </tbody></table>
        <div class="note">${signal.ok ? `Signal tag from the VerdictSubmitted event in transaction <span class="mono">${signal.signature.slice(0, 12)}…</span>` : signal.reason + ". The account stores the votes, not why a seat voted that way."}</div>`;
    }

    // B2: the room account's mode byte and the verdict account's mode byte answer different
    // questions. A reader who sees "live" beside "practice" on the same page is owed the
    // difference in one plain sentence, not left to infer it.
    const modeNote =
      verdict && verdict.rec.mode !== r.mode
        ? `<div class="note" style="margin-top:10px"><strong>Two modes, two accounts.</strong> The room account was opened as ${MODE_NAMES[r.mode] || "mode " + r.mode} (${roomByte("mode")}) and the verdict account is marked ${MODE_NAMES[verdict.rec.mode] || "mode " + verdict.rec.mode} (${verdictByte("mode")}). They answer different questions: the room's mode is how the room was opened, the verdict's mode is what the round turned out to be. A round where only one seat voted is written as practice, whichever way the room was opened. Practice is the mode byte and it arrives two ways: a room opened as practice keeps that byte, and a round that closed with one seat is written as practice whatever the room was opened as. So the byte alone does not say how many seats voted; the player count does, and this page prints it.</div>`
        : "";
    box.innerHTML = `
      <div class="stampwrap" style="justify-content:flex-start"><div class="stamp ${noVerdict || pending ? "legacy" : tie ? "rug" : isRug ? "rug" : "real"}" style="font-size:38px;padding:10px 18px">${
        pending ? "Pending" : noVerdict ? (legacy ? "Legacy" : "No record") : tie ? "Split" : isRug ? "Rug" : "Real"
      }<small>${verdict ? "player's ruling · " + (MODE_NAMES[verdict.rec.mode] || verdict.rec.mode) : legacy ? "older layout · not decoded" : pending ? "no verdict yet · round still open" : votesCast(r) ? `no record · ${votesCast(r)} vote${votesCast(r) === 1 ? "" : "s"} cast` : "no record · no votes"}</small></div></div>
      <div class="rechead">Room ${r.room_id} <span class="badge ${drawn ? "drawn" : "nodraw"}">${drawn ? "draw recorded (nonce)" : "no draw record"}</span></div>
      ${roomStateNote}
      ${modeNote}
      <table class="sourcetable">
        <thead><tr><th>field</th><th>value</th><th>where it comes from</th></tr></thead>
        <tbody>${rows.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td class="src">${c}</td></tr>`).join("")}</tbody>
      </table>
      ${
        r.seats.length
          ? `<div class="rechead" style="margin-top:22px">Seats <span class="badge drawn">${r.seats.length} of ${r.seat_cap}</span><span class="src" style="margin-left:10px">${seatLine}</span></div>
             <table class="sourcetable"><thead><tr><th>seat</th><th>player</th><th>vote</th><th>submitted</th></tr></thead><tbody>${r.seats
               .map(
                 (s, i) =>
                   `<tr><td>${i + 1}</td><td class="mono" style="white-space:nowrap"><a class="plink" href="/player/${s.player}">${s.player.slice(0, 10)}…</a></td><td>${VOTE_NAMES[s.verdict] || "no vote"}${
                     s.simulated ? " sim" : ""
                   }</td><td class="src">${Number(s.submitted_at) ? new Date(Number(s.submitted_at) * 1000).toISOString().slice(0, 19).replace("T", " ") : "—"}</td></tr>`
               )
               .join("")}</tbody></table>
             <div class="note">Every seat on the room account, each linked to that player's record: every seat they took, the vote, and when. The account stores the vote byte, not a reason, so the player page never gives one.</div>`
          : ""
      }
      ${
        verdict
          ? `<div class="rechead" style="margin-top:22px">Verdict record <a class="mono" style="font-size:11px" href="/record/?addr=${verdict.address}">read the raw account</a></div>
             <table class="sourcetable"><thead><tr><th>field</th><th>value</th><th>where it comes from</th></tr></thead>
             <tbody>${vRows.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td class="src">${c}</td></tr>`).join("")}</tbody></table>${mintAssetPanel(room.address, verdict.address, verdict.rec)}`
          : legacy
          ? `<div class="note" style="margin-top:16px"><strong>A record exists in an older layout.</strong> This room was recorded before the program was redeployed, and its verdict account is ${legacy.bytes} bytes, which is neither of the two lengths this build decodes (228 and the 212 byte one written before the disclaimer grew). This page labels it and does not decode it, so it shows no stamp, split or dissent. <a class="mono" href="${EXPLORER(legacy.address)}" target="_blank" rel="noopener">verdict account on devnet</a></div>`
          : r.state === 3
          ? `<div class="note" style="margin-top:16px">The room says recorded, but this read found no verdict account for it at its address, in the current or the pre-redeploy layout. No stamp is shown.</div>`
          : `<div class="note" style="margin-top:16px">No verdict account exists for this room yet, so there is no split, no dissent and no stamp to show.</div>`
      }
      ${dissentHtml}
      <div class="note" style="margin-top:16px">${
        hashMatches
          ? `The payload this build holds for ${sym(payload)} hashes to the same value the room stored, so the token page shows the fields this room opened with.${
              archived
                ? ` An archived copy of that same snapshot is held at <a class="mono" href="/data/payloads/${r.evidence_hash}.json">/data/payloads/${r.evidence_hash.slice(0, 16)}\u2026.json</a>, so the comparison stays possible after this build's payload changes. That archive is a file this site serves, not something the chain checks.`
                : ""
            }`
          : archiveNote({ storedHash: r.evidence_hash, current: payload, archived })
      }</div>
      ${archiveStatus({ storedHash: r.evidence_hash, current: payload, archived })}
      ${recomputeNote({ archived, storedScore: typeof r.fragility_at_open === "number" ? r.fragility_at_open / 10 : null })}
      <div class="disc-onchain" style="margin-top:18px">${verdict ? verdict.rec.disclaimer : DISCLAIMER}</div>
      <div class="whatnot">
        <strong>What this page does not say</strong>
        <ul>
          <li>It does not say the token is a scam or is safe. It shows what a room voted and what the screen said at open.</li>
          <li>It does not verify the score: the chain stores the number and a hash of the payload, and the comparison is done on the token page when a matching payload exists.</li>
          <li>It does not rank this room against other rooms.</li>
          <li>It does not explain a vote: the account stores the vote and the time, not the player's reasoning.</li>
          <li>It does not say hosting is permanent.</li>
        </ul>
      </div>
      <div class="note">Explorer: <a class="mono" href="${EXPLORER(room.address)}" target="_blank" rel="noopener">room account on devnet</a>${verdict ? ` · <a class="mono" href="${EXPLORER(verdict.address)}" target="_blank" rel="noopener">verdict account</a>` : ""} · both addresses read back before this page rendered.</div>`;
    // The outcome record for this room, if the collector has measured one. It is read from
    // the file the build wrote, never computed here: a page cannot invent a 24 hour price.
    const oc = (state.outcomes || []).find((x) => x.mint === mint && String(x.room_id) === String(roomId));
    if (oc) box.insertAdjacentHTML("beforeend", outcomeLineHTML(oc));
    wireMintAsset(room.address, verdict ? verdict.address : null, verdict ? verdict.rec : null);
    // A room whose hour is over and that nobody ever joined will never start, and if it was handed
    // to the rollup it holds its rent there. The host can take it back; anyone else is refused by
    // the program, and the page says so instead of hiding the link.
    const reclaimLink = $("rr-reclaim");
    if (reclaimLink) reclaimLink.onclick = async (ev) => {
      ev.preventDefault();
      reclaimLink.textContent = "reclaiming\u2026";
      try {
        const res = await wallet.reclaimOpenRoom({ mint, roomId, onStatus: (t) => { reclaimLink.textContent = t; } });
        reclaimLink.parentNode.innerHTML = `Room closed and its rent returned. <a href="https://explorer.solana.com/tx/${res.signature}?cluster=devnet" target="_blank" rel="noopener">reclaim transaction</a>`;
      } catch (e) {
        reclaimLink.textContent = "reclaim it";
        setWriteStatus(`could not reclaim this room: ${(e && e.message) || e}`);
      }
    };
  } catch (e) {
    console.error("room read failed", e);
    box.innerHTML = failLine("This room account on devnet", String((e && e.message) || e));
  }
}

/* ── ledger ──────────────────────────────────────────────── */
// These are payload scores, not verdicts, and the rows come from the same renderer the
// build writes into the prerendered page. See ledgerblock.js.
function renderLedger() {
  $("full-list").innerHTML = ledgerFullRows(state.tokens, { history: state.history });
  $("partial-list").innerHTML = ledgerPartialRows(state.tokens);
  $("partial-note").textContent = LEDGER_NOTE;
  renderCgPanels();
}

/* The ledger is where a reader comes to check a number, so the CoinGecko inputs sit here with
   the arithmetic beside them, one block per token in the payload. Built once; a second call
   does nothing rather than stacking a second copy. */
function renderCgPanels() {
  const view = $("view-ledger");
  if (!view) return;
  let box = $("cg-panels");
  if (!box) {
    box = document.createElement("section");
    box.id = "cg-panels";
    box.className = "card";
    box.style.marginTop = "26px";
    box.style.padding = "22px 24px 20px";
    view.appendChild(box);
  }
  box.innerHTML =
    `<div class="rechead">CoinGecko inputs behind these scores</div>
     <div class="note">Each block names the CoinGecko numbers that entered the score for one token, the arithmetic that used them, and the endpoint and fetch time behind them. A reader can redo the division and the flow sum instead of trusting the printed score.</div>` +
    state.tokens
      .map(
        (t) =>
          `<div class="rechead" style="margin-top:20px">${sym(t)} <span class="mono" style="font-size:11px">${t.mint}</span></div>${coingeckoPanel(t)}`
      )
      .join("");
}

/* ── the room list ───────────────────────────────────────── */
// Read from devnet when the page opens, from the same two reads the /check page uses: every
// room account and every verdict account this program holds. It used to come from
// /data/rooms.txt, a fragment written at build time, which said "2 rooms" for a mint the chain
// had six of. A read that fails says so; the old fragment is never shown as if it were now.
async function renderRooms() {
  const box = $("rooms-list");
  if (!box) return;
  const stampEl = $("rooms-read-at");
  box.innerHTML = `<div class="note">Reading every room account and every verdict account this program holds on devnet&hellip;</div>`;
  // The three reads go out one at a time, not as a burst, because devnet rate-limits
  // getProgramAccounts per method and the third call in a burst is the one that gets refused.
  // A call that is still refused is tried once more after a longer pause, inside the helper; if
  // that fails too the page says so rather than showing a list from an older read.
  try {
    const { rooms, verdicts } = await loadRoomsAndVerdicts();
    const at = new Date().toISOString();
    // The program holds more room accounts than rooms: two rooms also have a second, delegate
    // account written by PrepareDelegateRoom. One row per room, keeping the first account in the
    // read, which is the account the room page opens (it takes the first match too), so a row and
    // the page it links to cannot land on different accounts.
    const seenRoom = new Set();
    const uniqueRooms = [];
    for (const r of rooms) {
      const key = `${r.rec.mint}:${r.rec.room_id}`;
      if (seenRoom.has(key)) continue;
      seenRoom.add(key);
      uniqueRooms.push(r);
    }
    const delegateCopies = rooms.length - uniqueRooms.length;
    const byMint = new Map();
    const bucket = (mint) => {
      if (!byMint.has(mint)) byMint.set(mint, { mint, rooms: [], verdicts: [] });
      return byMint.get(mint);
    };
    for (const r of uniqueRooms) bucket(r.rec.mint).rooms.push({ ...r.rec, address: r.address });
    for (const v of verdicts) bucket(v.rec.mint).verdicts.push({ ...v.rec, address: v.address });
    if (!byMint.size) {
      box.innerHTML = `<div class="note">The program holds no room accounts on devnet right now.</div>`;
      if (stampEl) stampEl.textContent = `read from devnet ${at}`;
      return;
    }
    const symOf = (mint) => {
      const t = state.tokens.find((x) => x.mint === mint);
      return t ? sym(t) : mint.slice(0, 6) + "\u2026";
    };
    const html = [...byMint.values()]
      .sort(
        (a, b) =>
          Math.max(...b.rooms.map((r) => r.opened_at), ...b.verdicts.map((v) => v.closed_at)) -
          Math.max(...a.rooms.map((r) => r.opened_at), ...a.verdicts.map((v) => v.closed_at))
      )
      .map(({ mint, rooms: rs, verdicts: vs }) => {
        const verdictFor = (roomId) => vs.find((v) => String(v.room_id) === String(roomId)) || null;
        // Rooms that carry a record come first, newest first; rooms that were opened and never
        // finished follow, newest first. Nothing is hidden and nothing is dropped: the count line
        // above still covers every room, and every row still opens its own room page.
        const sorted = rs.slice().sort((a, b) => {
          const av = verdictFor(a.room_id) ? 1 : 0;
          const bv = verdictFor(b.room_id) ? 1 : 0;
          if (av !== bv) return bv - av;
          return b.opened_at - a.opened_at;
        });
        const rows = sorted
          .map((r, i) => {
            const when = new Date(r.opened_at * 1000).toISOString().slice(0, 10);
            // A room written during testing has a verdict account, but this build does not
            // publish it as a result: the row stays so the counts reconcile, and it prints no
            // verdict figure at all.
            if (placeholderHashPrefix(r.evidence_hash) !== null) {
              return `<div class="row"><div class="rk">${String(i + 1).padStart(2, "0")}</div>
      <div><div class="tk"><a href="/room/${mint}/${r.room_id}/">${symOf(mint)} &middot; room ${r.room_id}</a></div>
      <div class="rmeta">${MODE_NAMES[r.mode] || "mode " + r.mode} &middot; opened ${when} &middot; not published by this build</div></div>
      <div class="sc"></div></div>`;
            }
            const v = verdictFor(r.room_id);
            const verdictBit = v
              ? `${v.mode === 1 ? "practice record" : "public record"} &middot; ${v.rug_votes} rug / ${v.real_votes} real &middot; ${(v.split_bps / 100).toFixed(2)}% split &middot; ${v.dissent} dissent`
              : roomIsOver(r) ? "no record" : "no votes yet";
            const over = roomIsOver(r);
            const word = v ? (v.rug_votes === v.real_votes ? "split" : v.rug_votes > v.real_votes ? "rug" : "real") : over ? "no record" : "open";
            return `<div class="row"><div class="rk">${String(i + 1).padStart(2, "0")}</div>
      <div><div class="tk"><a href="/room/${mint}/${r.room_id}/">${symOf(mint)} &middot; room ${r.room_id}</a></div>
      <div class="rmeta">${roomIsOver(r) && Number(r.state) < 2 ? closedWord(r) : STATE_NAMES[r.state] || "state " + r.state} &middot; room opened ${MODE_NAMES[r.mode] || "mode " + r.mode} &middot; ${when} &middot; ${verdictBit}</div></div>
      <div class="sc">${word}</div></div>`;
          })
          .join("");
        const withRecord = sorted.filter((r) => verdictFor(r.room_id)).length;
        const orderNote = withRecord && withRecord < sorted.length
          ? `<div class="note">${withRecord} of these room${sorted.length === 1 ? "" : "s"} carr${withRecord === 1 ? "ies" : "y"} a record and come first. The other ${sorted.length - withRecord} were opened and the round never finished, so nothing was written; they are listed after, and each one still opens its own page.</div>`
          : "";
        return `<div class="rg"><span>${symOf(mint)}</span><span>${sorted.length} room${sorted.length === 1 ? "" : "s"} &middot; newest ${sorted.length}</span></div>${orderNote}${rows}`;
      })
      .join("");
    box.innerHTML =
      html +
      `<div class="note">Two mode words can sit on one row and both be right: the row says how the room was opened, and the record says what was written. A public record needs two seats, so a room opened as public that closes with one seat is written as a practice record. The player count is the fact that settles it, and every row opens a room page that prints it.</div>` +
      (delegateCopies > 0
        ? `<div class="note">The program holds ${rooms.length} room accounts for these ${uniqueRooms.length} rooms: ${delegateCopies === 1 ? "one room also has" : `${delegateCopies} rooms also have`} a second, delegate account on chain, written by the program's PrepareDelegateRoom instruction. This list shows each room once, and each row opens the same account the room page opens: the first the program lists for that room id.</div>`
        : "");
    // textContent, not innerHTML: entities here print as the word "&middot;".
    // The stamp uses the same two words /proof/ uses for the same numbers: rooms, and closed
    // rooms. A closed room is a verdict account, and the ones carrying a placeholder evidence
    // hash are not published as results, so the published count is printed when it differs.
    const closed = verdicts.length;
    const published = verdicts.filter((v) => placeholderHashPrefix(v.rec.evidence_hash) === null).length;
    if (stampEl) stampEl.textContent = `${uniqueRooms.length} rooms \u00b7 ${closed} closed${published === closed ? "" : ` \u00b7 ${published} published`} \u00b7 devnet ${at}`;
  } catch (e) {
    console.error("room list read failed", e);
    box.innerHTML = `<div class="note">The room list could not be read from devnet just now, after a second attempt at each call. Nothing is shown rather than a list from an older read: the ledger and each room page read their own accounts again.</div>`;
    if (stampEl) stampEl.textContent = "read failed";
  }
}

/* ── views + router ──────────────────────────────────────── */
const VIEWS = ["room", "rooms", "verdict", "record", "tokencheck", "roompage", "playerpage", "ledger", "reader", "how"];

function show(view) {
  // The prerendered pages do not all carry every view (none of them carries the player view),
  // and one missing element used to throw here, which stopped the router and left a blank
  // screen behind a changed URL. A missing view is skipped, and a route whose own view is not
  // on this page loads that page for real instead of showing nothing.
  const target = $("view-" + view);
  if (!target) {
    const home = { room: "/", rooms: "/room/", record: "/record/", ledger: "/ledger/", reader: "/reader/", how: "/how/", tokencheck: "/check/", roompage: "/room/", playerpage: "/player/" }[view];
    if (home && location.pathname !== home) { location.href = home; return; }
  }
  for (const v of VIEWS) {
    const el = $("view-" + v);
    if (el) el.classList.toggle("hidden", v !== view);
  }
  // The prerendered check pages carry body.checkpage; a check page rendered in the
  // shell wears the same class so both look like the same page.
  document.body.classList.toggle("checkpage", view === "tokencheck");
  for (const v of ["room", "record", "ledger", "reader", "how"]) {
    const b = $("nav-" + v);
    if (b) b.setAttribute("aria-current", v === view || (view === "rooms" && v === "room") || (view === "tokencheck" && v === "record") || (view === "roompage" && v === "room") ? "true" : "false");
  }
  if (view === "ledger") renderLedger();
  markReadOnly(view);
  window.scrollTo({ top: 0, behavior: "instant" });
}

/* The record reader, the reader, the ledger, the rooms list and the explanations only read
   devnet. They never ask a wallet to sign. Each says so once, under its heading. */
const READ_ONLY_VIEWS = ["record", "reader", "ledger", "rooms", "tokencheck", "roompage", "how"];
function markReadOnly(view) {
  if (!READ_ONLY_VIEWS.includes(view)) return;
  const main = $("view-" + view);
  if (!main || main.querySelector(".readonly-note")) return;
  const note = document.createElement("p");
  note.className = "note readonly-note";
  // A room page is not read-only: it can mint the record asset. Saying otherwise there was
  // false, so the sentence is written per page instead of copied to all of them.
  note.textContent =
    view === "roompage"
      ? "This page reads the room and its record from devnet and signs nothing by itself. The one control on it that can ask a wallet to sign is the record asset mint, and only when you press that button yourself."
      : "This page reads and nothing else: it has no write control, and nothing on it asks a wallet to sign. Writing a record is not wired to this page; records are written from a round on the home page, with a devnet wallet.";
  const head = main.querySelector(".masthead") || main.firstElementChild;
  if (head) head.after(note);
  else main.prepend(note);
}

function route() {
  const p = location.pathname.replace(/\/+$/, "");
  const q = new URLSearchParams(location.search);
  // The navy stage and the tilted case file live on the home page only.
  document.body.classList.toggle("is-home", p === "" || p === "/");
  if (p === "" || p === "/") {
    // On a short screen the sub-score table would push the ruling buttons off the page, so it
    // starts collapsed there. Nothing is hidden: the summary line stays and one click opens it.
    for (const d of document.querySelectorAll("#step2 details.subs")) d.open = window.innerHeight >= 950;
    homeSet(1);
    if (state.tokens && state.tokens.length) loadToken(state.index);
  }
  let m;
  if ((m = p.match(/^\/check\/([1-9A-HJ-NP-Za-km-z]{32,44})$/))) {
    renderTokenCheck(m[1]);
    show("tokencheck");
  } else if ((m = p.match(/^\/room\/([1-9A-HJ-NP-Za-km-z]{32,44})\/(\d+)$/))) {
    show("roompage");
    renderRoomPage(m[1], m[2]);
  } else if ((m = p.match(/^\/player\/([1-9A-HJ-NP-Za-km-z]{32,44})$/))) {
    show("playerpage");
    renderPlayerPage(m[1]);
  } else if (p === "/record" || p === "/check") {
    // /check/ is the address the nav's "Check a record" item points at, and bare /check/ used to
    // fall through to the round screen below, so the nav label and the screen disagreed. It renders
    // the same view /record/ does; /check/<mint> still renders the token check.
    show("record");
    if (q.get("addr")) {
      $("check-input").value = q.get("addr");
      readRecord(q.get("addr"));
    }
  } else if (p === "/room") {
    show("rooms");
    renderRooms();
  }
  else if (p === "/ledger") show("ledger");
  else if (p === "/reader") show("reader");
  else if (p === "/how") show("how");
  else {
    show("room");
    if (q.get("ruling")) ruling(q.get("ruling") === "real" ? "real" : "rug");
  }
}

function navTo(path) {
  history.pushState({}, "", path);
  route();
}

/* ── boot ────────────────────────────────────────────────── */
async function boot() {
  $("fairness-line").textContent = fairnessLine();
  $("how-fairness").textContent = fairnessLine() + " " + FAIRNESS.limits[0];
  $("how-return").textContent = FAIRNESS.returnPath.sentence;
  $("v-disclaimer").textContent = DISCLAIMER;
  // The nav is real links, so every section has its own address and works without this script.
  // With the script, the click is taken over and the page changes without a reload.
  for (const [id, path] of [["nav-room", "/room/"], ["nav-record", "/record/"], ["nav-ledger", "/ledger/"], ["nav-reader", "/reader/"], ["nav-how", "/how/"]]) {
    const el = $(id);
    if (!el) continue;
    el.onclick = (e) => {
      e.preventDefault();
      navTo(path);
    };
  }
  $("btn-check").onclick = () => readRecord($("check-input").value);
  $("check-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") readRecord($("check-input").value);
  });
  $("btn-open-check").onclick = () => navTo("/record");
  // Reader: each field row opens its own explanation, and closes again.
  document.querySelectorAll(".ftable .qbtn").forEach((b) => {
    b.onclick = () => {
      const row = b.closest("tr");
      const detail = row.nextElementSibling;
      const open = b.getAttribute("aria-expanded") === "true";
      b.setAttribute("aria-expanded", String(!open));
      b.textContent = open ? "?" : "×";
      if (detail && detail.classList.contains("qrow")) detail.classList.toggle("hidden", open);
    };
  });
  const dis = $("how-disclaimer");
  if (dis) dis.textContent = DISCLAIMER;
  $("btn-rug").onclick = () => ruling("rug");
  $("btn-real").onclick = () => ruling("real");
  paintRoundLine();
  const go1 = $("go1");
  const goPub = $("go-public");
  // Two doors, both named on screen. The primary writes a solo practice record now: one seat,
  // no second player needed, and the record is marked practice on chain. The hour's public
  // round is the second button, because a solo visitor must never be parked in a room that is
  // waiting for a stranger.
  const startRound = async (wantPublic) => {
    if (go1 && go1.disabled) return;
    // Step 1 and 2: connect, or say why not. The round never opens from here.
    if (ctaState !== "connected" && !wallet.confirmedAddress()) {
      setCta("connecting");
      // A locked extension answers nothing at all: the wallet's own window asks to unlock, and
      // this page used to sit silent while it did. Say what is being waited for, and say when the
      // wait has gone on too long.
      const pre0 = $("h-pre");
      if (pre0) pre0.innerHTML = "<strong>Waiting for your wallet.</strong> If the extension is locked, unlock it and it will answer. Connecting signs nothing and sends nothing.";
      const slow = setTimeout(() => {
        if (ctaState !== "connecting" || !pre0) return;
        pre0.innerHTML = "<strong>Your wallet has not answered.</strong> Unlock the extension and press Connect again. A locked or unresponsive extension shows nothing at all. If that does not bring it back, open its own window and check it is on devnet. Nothing has been signed and nothing has been sent.";
      }, 15000);
      const res = await connectOnly();
      clearTimeout(slow);
      if (!res.ok) { setCta("failed", res.why); return; }
      setCta("connected");
      const pre = $("h-pre");
      if (pre) pre.innerHTML = `Wallet connected: ${shortAddr(res.who)}. <strong>Practice alone</strong> writes a practice record now, with one seat. <strong>Join the hour's public round</strong> waits for a second seat. Either way the round is sixty seconds and your ruling is signed at the end.`;
      return;
    }
    if (go1) go1.disabled = true;
    const ready = await ensureWallet();
    if (go1) go1.disabled = false;
    if (!ready) { setCta("failed", "This wallet cannot write a devnet record from this page."); return; }
    // The hour is read here, after the wallet step, not at page load: connecting can take twenty
    // seconds and the hour can turn over inside it. If this page was opened in an earlier hour,
    // the card moves to the current hour's case before anything is opened, so the mint and the
    // room id in the write come from one hour instead of two.
    const hourNow = currentHour();
    if (wantPublic && hourNow.token && state.tokens[state.index] && state.tokens[state.index].mint !== hourNow.token.mint) {
      const at = state.tokens.findIndex((x) => x.mint === hourNow.token.mint);
      state.index = at >= 0 ? at : 0;
      loadToken(state.index);
      paintRoundLine();
    }
    paintJoinLabel();
    // The public round is the room on the hour: the room id is the hour bucket, so a second
    // player joining in the same hour derives the same room and can take the other seat. Only
    // the public button goes looking for it.
    let shared = null;
    let hourRoomFinished = false;
    if (wantPublic) {
      const t0 = hourNow.token || state.tokens[state.index];
      if (t0) {
        const bucket = hourNow.bucket;
        try {
          const snap = await wallet.roomSnapshot(t0.mint, bucket);
          if (!snap || !roomIsOver(snap)) shared = { bucket, roomId: bucket, seats: snap ? snap.seats.length : 0 };
          else hourRoomFinished = true;
        } catch (e) {
          // A failed chain read used to look exactly like "there is no room this hour": the page
          // quietly fell back to a solo round and the visitor never learned that their Join was
          // never checked. The fallback is unchanged; only the silence goes. If the public round
          // fails, this is the line that tells us why.
          shared = null;
          const why = (e && e.message) || String(e);
          const pre = $("h-pre");
          if (pre) {
            pre.innerHTML = `<strong>Join could not be checked.</strong> Reading this hour's room from devnet failed, so this page cannot say whether the public round is open: ${esc(why)}. Nothing was opened and nothing was signed. What runs now is a solo practice room, and the chain marks its record practice.`;
          }
        }
      }
    }
    // A room this hour can already be finished by two other people, and then Join is a dead end:
    // the page says the hour's room is finished and names the next one instead of sending a judge
    // into a closed room.
    if (hourRoomFinished) {
      const pre0 = $("h-pre");
      const nextHour = currentHour((hourNow.bucket + 1) * 3600000);
      if (pre0) {
        pre0.innerHTML = `<strong>The public room for this hour is already finished.</strong> A round closes about a minute after its second seat is taken, so this hour's room cannot be joined again. You can play alone now and the chain marks it practice, or come back for the next public room${
          nextHour && nextHour.token ? ` at ${hourLabel(hourNow.bucket + 1)} with case ${sym(nextHour.token)} (room ${hourNow.bucket + 1})` : ` at ${hourLabel(hourNow.bucket + 1)}`
        }.`;
      }
    }
    state.shared = shared;
    state.roomId = shared ? shared.roomId : Date.now();
    if (shared) {
      state.room.mode = "public";
      if ($("mode")) $("mode").textContent = "live (public room)";
      if ($("seats")) $("seats").textContent = shared.seats ? `${shared.seats} of 2 seated \u00b7 the hour's room is open` : "opens on join, devnet";
      if ($("room-account")) $("room-account").textContent = wallet.support().ok ? "the hour's room, devnet" : "the hour's room, devnet \u00b7 no wallet in this browser";
    } else {
      state.room.mode = "solo";
      if ($("mode")) $("mode").textContent = hourRoomFinished ? "closed for this hour" : "practice (solo)";
      if ($("seats")) $("seats").textContent = hourRoomFinished ? "the hour's room is closed" : "1 seat \u00b7 solo round \u00b7 no second seat coming";
      if ($("room-account")) $("room-account").textContent = hourRoomFinished ? "the hour's room, devnet \u00b7 closed" : "opens on ruling, devnet \u00b7 practice";
    }
    paintWalletDoor();
    paintRoundInstruction();
    paintRulingNote();
    paintClockVisibility();
    homeSet(2);
    startTimer();
  };
  startPublicJoin = () => { if (location.pathname !== "/") navTo("/"); return startRound(true); };
  if (go1) go1.onclick = () => startRound(false);
  if (goPub) goPub.onclick = () => startRound(true);
  // The practice door on the home page: the same round, started without asking for a wallet, and
  // nothing is written at the end. It is the same path the "play anyway" link already took, offered
  // before the round instead of after a wallet has already failed.
  const goPractice = $("go-practice");
  if (goPractice) goPractice.onclick = () => {
    state.shared = null;
    state.room.mode = "solo";
    state.roomId = Date.now();
    homeSet(2);
    startTimer();
  };
  const moreBtn = $("btn-more");
  if (moreBtn) moreBtn.onclick = () => { $("fields").classList.remove("trim"); moreBtn.classList.add("hidden"); };
  const nextCase = () => { state.shared = null; state.room.mode = "solo"; state.roomId = Date.now(); loadToken(state.index + 1); homeSet(2); startTimer(); };
  const go2 = $("go2");
  if (go2) go2.onclick = nextCase;
  const nb2 = $("btn-next-timeout");
  if (nb2) nb2.onclick = nextCase;
  // Copy link: the permalink to this room, the page that reads the record back from
  // devnet. No image is generated. If the browser refuses the clipboard, the link goes
  // into a read-only field the reader can select and copy themselves.
  const copyBtn = $("btn-copy");
  if (copyBtn) copyBtn.onclick = async () => {
    const tk = state.tokens[state.index];
    const url = `${location.origin}/room/${tk.mint}/${state.roomId}`;
    const msg = $("copy-msg");
    try {
      await navigator.clipboard.writeText(url);
      copyBtn.textContent = "Copied";
      if (msg) msg.textContent = "";
      setTimeout(() => { copyBtn.textContent = "Copy link"; }, 2000);
    } catch (e) {
      copyBtn.textContent = "Copy link";
      if (msg) {
        msg.innerHTML = `Copy was blocked by the browser. Select this link: <input class="copyinput" readonly value="${esc(url)}">`;
        const inp = msg.querySelector("input");
        if (inp) { inp.select(); }
      }
    }
  };
  $("btn-next").onclick = () => {
    navTo("/room");
    loadToken(state.index + 1);
  };
  document.addEventListener("keydown", (e) => {
    if ($("view-room").classList.contains("hidden")) return;
    const k = e.key.toLowerCase();
    if (k === "r") ruling("rug");
    if (k === "l") ruling("real");
  });
  window.addEventListener("popstate", route);
  for (const b of document.querySelectorAll(".modebtn")) {
    b.onclick = () => {
      if (state.shared) return;
      for (const o of document.querySelectorAll(".modebtn")) o.setAttribute("aria-pressed", String(o === b));
      state.room.mode = b.dataset.mode;
      $("mode").textContent = b.dataset.mode === "public" ? "public room · not checked yet" : "practice (solo)";
      $("seats").textContent = b.dataset.mode === "public" ? "read from this hour's room when you join" : "1 seat \u00b7 solo round \u00b7 no second seat coming";
      // The record line says the wallet fact too: the header chip is easy to miss, and this is the
      // line a player reads to know whether a record can come out of the round at all.
      const noSign = !wallet.support().ok;
      $("room-account").textContent = b.dataset.mode === "public"
        ? (noSign ? "opens on join, devnet \u00b7 no wallet in this browser" : "opens on join, devnet")
        : "opens on ruling, devnet \u00b7 practice";
      paintWalletDoor();
      paintRoundInstruction();
      paintRulingNote();
      paintClockVisibility();
      paintJoinLabel();
    };
  }
  paintAges();
  try {
    const [resTok, resCases, resIdx, resOut] = await Promise.all([
      fetch("/data/tokens.json", { cache: "no-store" }),
      fetch("/data/cases.json", { cache: "no-store" }),
      fetch("/data/payloads/index.json", { cache: "no-store" }).catch(() => null),
      fetch("/data/outcomes.json", { cache: "no-store" }).catch(() => null),
    ]);
    state.tokens = await resTok.json();
    paintSnapshotLine();
    // The archive index carries the earlier payloads behind each mint, so a ledger row can
    // print what the same number was before this build without a second chain read.
    if (resOut && resOut.ok) {
      try {
        const oj = await resOut.json();
        state.outcomes = Array.isArray(oj.records) ? oj.records : [];
      } catch (e) {
        state.outcomes = [];
      }
    }
    if (resIdx && resIdx.ok) {
      try {
        state.history = historyMap(await resIdx.json());
      } catch (e) {
        state.history = {};
      }
    }
    try {
      const cj = await resCases.json();
      state.cases = Array.isArray(cj.mints) && cj.mints.length ? cj.mints : null;
    } catch (e) {
      state.cases = null;
    }
    // The round case is the hour's case, derived from the hour and the frozen list, so the
    // line above is true across rebuilds: whoever opens the page in a given hour starts on
    // that hour's case.
    if (isHomeFlow() && state.tokens.length) {
      const mint = caseMintForHour(Date.now());
      const i = mint ? state.tokens.findIndex((t) => t.mint === mint) : -1;
      state.index = i >= 0 ? i : 0;
    }
    heldSeat = await reconcileWait();
    paintRoundLine();
    paintJoinLabel();
    paintWalletDoor();
    setInterval(refreshHourLabels, 30000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshHourLabels(); });
    setCta(wallet.confirmedAddress() ? "connected" : "idle");
    // The hour's case, not the first one in the list: state.index was just set from the
    // hour above, and loading 0 showed JUP while the round's case was JTO.
    loadToken(state.index);
  } catch (e) {
    const at = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
    $("token-name").textContent = "data not available";
    $("token-flags").textContent = `The payload could not be loaded at ${at}. Nothing is shown rather than a remembered number. (${(e && e.message) || e})`;
    $("ruling-note").textContent = "The evidence payload could not be loaded, so the panel prints data not available rather than a number.";
  }
  route();
  // An addr parameter is a link someone was handed, so it is read here too: the router already
  // does it, and this makes the page independent of anything that could stop the router first.
  {
    const deep = new URLSearchParams(location.search).get("addr");
    const inp = $("check-input");
    if (deep && inp && inp.value !== deep) {
      inp.value = deep;
      readRecord(deep);
    }
  }
}

/* The prerendered lists carry a fetch time, not an age: an age written into the HTML at build
   time is wrong the moment the build is a minute old. Every .age[data-ts] on the page is
   painted here, and repainted every minute, so no page can serve a stale "3 min old". */
function paintAges() {
  for (const el of document.querySelectorAll(".age[data-ts]")) {
    el.textContent = ageLine(el.dataset.ts).text;
  }
  for (const el of document.querySelectorAll(".age-badge[data-ts]")) {
    el.style.display = ageLine(el.dataset.ts).stale ? "" : "none";
  }
}
paintAges();
setInterval(paintAges, 60000);

boot();
