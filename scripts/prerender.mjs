// The prerendered pages are build artifacts, and this script is the only thing that writes
// them. It takes one payload read (data/tokens.json) and one chain read, then writes the
// /check/<mint> card, the record snapshot on it, the machine JSON at /verdict/<mint> and the
// badge SVG from that same moment. Nothing on those pages is typed by hand, so the card and
// the rows cannot disagree with each other or with the payload this build serves.
//
// Run it through scripts/rebuild.sh, after the payload refresh. Exit code 1 means nothing was
// written.
import fs from "node:fs";
import path from "node:path";
import { loadProgramAccounts, MODE_NAMES, STATE_NAMES } from "../record.js";
import { recordBlock, emptyBlock } from "../recordblock.js";
import { payloadCardHTML, symOf } from "../card.js";
import { DISCLAIMER, NETWORK, scoreAtOpen } from "../foundation.js";
import { ledgerFullRows, ledgerPartialRows, historyMap, historyTableHTML, HISTORY_N } from "../ledgerblock.js";
import { outcomeLineHTML, outcomeLinesHTML, tallyHTML, ruleExampleHTML, placeholderHashPrefix } from "../outcomes.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const abs = (p) => path.join(ROOT, p);
const readJson = (p) => JSON.parse(fs.readFileSync(abs(p), "utf8"));
const write = (p, s) => {
  fs.mkdirSync(path.dirname(abs(p)), { recursive: true });
  fs.writeFileSync(abs(p), s);
};
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// A zero timestamp is not 1970: a room that has not started stores zeros, and a zero printed as
// a date is a date the room never had.
const iso = (sec) => (Number(sec) ? new Date(Number(sec) * 1000).toISOString() : "not recorded");
const day = (isoStr) =>
  new Date(isoStr).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

const tokens = readJson("data/tokens.json");
if (!Array.isArray(tokens) || tokens.length === 0) {
  console.error("prerender: data/tokens.json holds no tokens, nothing written");
  process.exit(1);
}

// A card whose evidence hash has no archived snapshot is the exact thing the archive step
// exists to prevent, so refuse before writing anything.
const unarchived = tokens.filter((t) => !fs.existsSync(abs(`data/payloads/${t.evidence_hash}.json`)));
if (unarchived.length) {
  console.error(
    `prerender: no archived snapshot for ${unarchived.map((t) => `${t.symbol || t.mint.slice(0, 6)} ${String(t.evidence_hash).slice(0, 12)}`).join(", ")}, nothing written`
  );
  process.exit(1);
}

const [rooms, verdicts] = await Promise.all([loadProgramAccounts(518), loadProgramAccounts([228, 212])]);
const at = new Date().toISOString();
const template = fs.readFileSync(abs("scripts/check-template.html"), "utf8");
const summary = [];
// ---------------------------------------------------------------------------
// The ledger. Its rows are payload scores, so they are written from the same
// tokens this build serves; the static copy is what a reader sees before (or
// without) JavaScript, and app.js repaints the ages when the page opens. The
// snapshot line names which payload set the ranking came from, because the
// Token Check page re-reads the payload and this ranking does not.
function replaceListInner(html, id, inner) {
  const at = html.indexOf(`id="${id}"`);
  if (at < 0) return html;
  const open = html.lastIndexOf("<div", at);
  let i = open;
  let depth = 0;
  while (i < html.length) {
    if (html.startsWith("<div", i)) { depth += 1; i += 4; }
    else if (html.startsWith("</div>", i)) { depth -= 1; i += 6; if (depth === 0) break; }
    else i += 1;
  }
  const innerStart = html.indexOf(">", open) + 1;
  const innerEnd = i - 6;
  return html.slice(0, innerStart) + inner + html.slice(innerEnd);
}

// The archive index is what makes a payload comparable with the one before it. Read once,
// used by the ledger rows and by every check page, so the two cannot disagree.
const archiveIndex = (() => {
  try {
    const rows = JSON.parse(fs.readFileSync(abs("data/payloads/index.json"), "utf8"));
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    return [];
  }
})();
const history = historyMap(archiveIndex);

// The outcome record the collector wrote before this build ran. It is read here, never
// computed here: a page cannot invent a 24 hour price, it can only print what was measured.
const outcomes = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(abs("data/outcomes.json"), "utf8"));
    return Array.isArray(j.records)
      ? { records: j.records, generated_at: j.generated_at, census: j.census || null }
      : { records: [], generated_at: null, census: null };
  } catch (e) {
    return { records: [], generated_at: null, census: null };
  }
})();

{
  let ledger = fs.readFileSync(abs("ledger/index.html"), "utf8");
  ledger = replaceListInner(ledger, "full-list", ledgerFullRows(tokens, { staticAge: true, history }));
  ledger = replaceListInner(ledger, "partial-list", ledgerPartialRows(tokens, { staticAge: true }));
  const newest = tokens
    .filter((t) => t && t.fetched_at)
    .map((t) => t.fetched_at)
    .sort()
    .pop();
  const newestLabel = newest
    ? `${newest} (newest payload fetched, ${new Date(newest).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC)`
    : "no payload timestamp in this build";
  ledger = ledger.replace(
    /(<span class="mono" id="ledger-snapshot-ts">)[^<]*(<\/span>)/,
    `$1${newestLabel}$2`
  );
  write("ledger/index.html", ledger);
  summary.push(`ledger: ${tokens.length} payload row(s) written, snapshot ${newest || "unknown"}`);
}


for (const t of tokens) {
  const mint = t.mint;
  const myRooms = rooms.filter((a) => a.rec.mint === mint).map((a) => ({ ...a.rec, address: a.address }));
  const myVerdicts = verdicts.filter((a) => a.rec.mint === mint).map((a) => ({ ...a.rec, address: a.address }));
  const newest = myVerdicts.slice().sort((a, b) => Number(b.closed_at) - Number(a.closed_at))[0] || null;

  const recHtml = recordBlock({ mint, rooms: myRooms, verdicts: myVerdicts, roomsAt: at, verdictAt: at, pageGenerated: at, hideAtOpen: true }) || emptyBlock({ mint });
  const page = template
    .replaceAll("{{MINT}}", mint)
    .replaceAll("{{SYM}}", esc(symOf(t)))
    .replace(
      '<link rel="icon"',
      `<meta property="og:title" content="${esc(`${symOf(t)} — Trutinar check`)}">
<meta property="og:description" content="${esc(
        `${symOf(t)}: the record this program holds, and the evidence payload behind it. Fragility ${
          typeof t.fragility === "number" ? t.fragility.toFixed(1) : "n/a"
        } at ${t.fetched_at}, devnet.`
      )}">
<meta property="og:type" content="website">
<meta property="og:url" content="https://trutinar.pages.dev/check/${esc(mint)}">
<meta name="twitter:card" content="summary">
<link rel="icon"`
    )
    .replace("{{RECORD_HTML}}", recHtml)
    .replace("{{CARD_HTML}}", payloadCardHTML(t))
    .replace("{{HISTORY_HTML}}", historyTableHTML(mint, history[mint] || [], typeof t.fragility === "number" ? t.fragility : null))
    .replace(
      "{{OUTCOME_HTML}}",
      outcomeLinesHTML(outcomes.records.filter((r) => r.mint === mint))
    );
  if (page.includes("{{")) {
    console.error(`prerender: unsubstituted placeholder left in the page for ${mint}, nothing written`);
    process.exit(1);
  }
  write(`check/${mint}/index.html`, page);

  // The machine endpoint carries the same read as the page, so a script that reads it and a
  // person who reads the page are looking at one record.
  const room = newest ? myRooms.find((r) => r.room_id === newest.room_id) || null : null;
  const open = newest ? scoreAtOpen(newest.fragility_at_open) : { value: null, reason: "no verdict" };
  const verdictJson = {
    schema: "trutinar/verdict/1",
    network: NETWORK.name,
    program: NETWORK.program,
    mint,
    state: newest ? "ok" : "no verdict for this mint",
    considered: myVerdicts.length,
    generated_at: at,
    source:
      "build snapshot. This endpoint is served from the build, not from the chain: the public devnet RPC blocks Cloudflare's edge, so the record below is the one this build read at generated_at, and /check/<mint> re-reads devnet in the browser for the newest one.",
    record: newest
      ? {
          address: newest.address,
          room_id: newest.room_id,
          // The verdict's own mode byte, which is what the record page prints: the room mode
          // says how the room was opened, the verdict mode says what the round turned out to
          // be. The room's byte is carried separately rather than overwriting this one.
          mode: MODE_NAMES[newest.mode] || String(newest.mode),
          room_mode: room ? MODE_NAMES[room.mode] || String(room.mode) : null,
          opened_at: room ? iso(room.window_start) : null,
          closed_at: iso(newest.closed_at),
          player_count: (newest.seats || []).filter((v) => v !== 0).length,
          votes: { rug: newest.rug_votes, real: newest.real_votes },
          dissent: newest.dissent,
          split_bps: newest.split_bps,
          tie: newest.split_bps === 5000,
          simulated_seats: newest.simulated_seats,
          fragility_at_open: open.value,
          fragility_at_open_note: open.reason || null,
          evidence_hash: newest.evidence_hash,
          rule_set_version: newest.rule_set_version,
          disclaimer: DISCLAIMER,
        }
      : null,
    rooms: { count: myRooms.length },
    disclaimer: DISCLAIMER,
  };
  write(`verdict/${mint}/index.html`, JSON.stringify(verdictJson, null, 1));

  // The badge says the same thing in a README. It is a snapshot too, so it is rebuilt here
  // rather than left at whatever verdict the last hand-run produced.
  if (newest) {
    const rug = newest.rug_votes > newest.real_votes;
    const tie = newest.split_bps === 5000;
    // A badge travels without the page around it, so the mode travels with it: a practice
    // round must never read like a live ruling once it is pasted into a README.
    const modeWord = newest.mode === 0 ? "" : `${(MODE_NAMES[newest.mode] || "record").toUpperCase()} `;
    const label = tie
      ? `${modeWord}SPLIT ${newest.rug_votes}/${newest.real_votes} · ${day(iso(newest.closed_at))} · devnet`
      : `${modeWord}${rug ? "RUG" : "REAL"} ${newest.rug_votes}/${newest.real_votes} · ${day(iso(newest.closed_at))} · devnet`;
    const accent = tie ? "#6B7280" : rug ? "#B3261E" : "#2F6F4F";
    const w = Math.max(204, 24 + Math.round(label.length * 6.6));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${esc(label)}">
<title>${esc(`${DISCLAIMER} Recorded verdict for ${mint}: ${newest.rug_votes} rug, ${newest.real_votes} real, closed ${iso(newest.closed_at)}. This badge is not a live status.`)}</title>
<rect width="${w}" height="20" fill="#101418"/>
<rect x="0" y="0" width="4" height="20" fill="${accent}"/>
<text x="10" y="14" font-family="'Noto Sans Mono',ui-monospace,monospace" font-size="10.5" fill="#F2EDE3" letter-spacing="0.4">${esc(label)}</text>
</svg>`;
    write(`badge/${mint}.svg`, svg);
  }

  summary.push(
    `${symOf(t)} score ${t.fragility === null ? "n/a" : t.fragility.toFixed(1)} · hash ${String(t.evidence_hash).slice(0, 12)} · ${myRooms.length} room(s) · ${myVerdicts.length} verdict(s)`
  );
}

// Link previews. A shared /room/<mint>/<id> or /player/<address> link is served by the
// worker, which has no chain read of its own, so the facts a card needs are written here
// from the same read the pages use. A room the build does not know falls back to a generic
// card in the worker rather than a guessed score.
const cards = { generated_at: at, history_n: HISTORY_N, rooms: {}, players: {} };
const symForMint = (mint) => {
  const t = tokens.find((x) => x.mint === mint);
  return t ? symOf(t) : mint.slice(0, 6);
};
for (const a of rooms) {
  const r = a.rec;
  const v = verdicts.find((x) => x.rec.room_id === r.room_id && x.rec.mint === r.mint);
  const open = scoreAtOpen(r.fragility_at_open);
  const split = v ? `${v.rec.rug_votes} rug / ${v.rec.real_votes} real` : "open room, no ruling yet";
  const when = v ? iso(v.rec.closed_at) : iso(r.window_start);
  cards.rooms[`${r.mint}:${r.room_id}`] = {
    title: `Room ${r.room_id} · ${symForMint(r.mint)}`,
    description: `${split} · fragility ${open.value === null ? "n/a" : open.value.toFixed(1)} at open · ${when} · devnet`,
  };
  for (const seat of r.seats || []) {
    const addr = seat && typeof seat === "object" ? seat.player : seat;
    if (!addr) continue;
    const prev = cards.players[addr];
    const day = v ? iso(v.rec.closed_at) : iso(r.window_start);
    cards.players[addr] = {
      title: `Player ${addr.slice(0, 4)}…${addr.slice(-4)}`,
      description: `${(prev ? Number(prev.seats || 0) + 1 : 1)} seat(s) taken · last ruling ${day} · devnet`,
      seats: (prev ? Number(prev.seats || 0) + 1 : 1),
    };
  }
}
write("data/cards.json", JSON.stringify(cards, null, 1));

// The site-wide tally, written between the markers so the next build replaces it rather
// than appending a second one.
{
  let proof = fs.readFileSync(abs("proof/index.html"), "utf8");
  const start = "<!--OUTCOME_START-->";
  const end = "<!--OUTCOME_END-->";
  const a = proof.indexOf(start);
  const b = proof.indexOf(end);
  if (a < 0 || b < a) {
    console.error("prerender: outcome markers missing from proof/index.html, nothing written");
    process.exit(1);
  }
  const inner = tallyHTML(outcomes.records, outcomes.generated_at, outcomes.census);
  proof = proof.slice(0, a + start.length) + "\n" + inner + "\n" + proof.slice(b);
  write("proof/index.html", proof);
  summary.push(`outcome tally: ${outcomes.records.filter((r) => r.measurement).length} measured of ${outcomes.records.length} room(s) with a verdict`);
}

// The worked example of the outcome rules, written by scripts/rule-example.mjs before this build.
// Absent data means an honest empty state, never a typed-in example.
{
  let proof = fs.readFileSync(abs("proof/index.html"), "utf8");
  const start = "<!--RULE_EXAMPLE_START-->";
  const end = "<!--RULE_EXAMPLE_END-->";
  const a = proof.indexOf(start);
  const b = proof.indexOf(end);
  if (a >= 0 && b > a) {
    let ex = null;
    try {
      ex = JSON.parse(fs.readFileSync(abs("data/rule-example.json"), "utf8"));
    } catch (e) {
      ex = null;
    }
    const html = ex
      ? ruleExampleHTML(ex)
      : `<h2 id="rule-example">Worked example: the two rules</h2>\n<div class="note">No worked example was written for this build, so nothing is shown here rather than a typed one.</div>`;
    proof = proof.slice(0, a + start.length) + "\n" + html + "\n" + proof.slice(b);
    write("proof/index.html", proof);
    summary.push(`rule example: ${ex ? `room ${ex.room.room_id}, rule marks ${ex.rules.rule_marks_correct} right` : "none written"}`);
  }
}
// The read-only pages say so in their own HTML, not only after the router runs. A visitor who
// lands directly on one of them must get the sentence even if no script runs at all.
{
  const NOTE =
    '<p class="note readonly-note">This page reads and nothing else: it has no write control, and nothing on it asks a wallet to sign. Writing a record is not wired to this page; records are written from a round on the home page, with a devnet wallet.</p>';
  for (const [file, view] of [
    ["record/index.html", "record"],
    ["reader/index.html", "reader"],
    ["ledger/index.html", "ledger"],
    ["how/index.html", "how"],
  ]) {
    let h = fs.readFileSync(abs(file), "utf8");
    if (h.includes("readonly-note")) continue;
    const marker = `<main id="view-${view}">`;
    const at = h.indexOf(marker);
    if (at < 0) continue;
    h = h.slice(0, at + marker.length) + "\n    " + NOTE + h.slice(at + marker.length);
    write(file, h);
  }
}
// The docket. Every room account this program holds, grouped by mint, written at build time from
// the same chain read the rest of this build uses. It used to be a hand-kept fragment from an
// older build, which is why it claimed "every room account" and showed three mints; app.js
// repaints this list from the chain when the page opens, and this copy is what a reader sees
// before (or without) JavaScript.
{
  const symOf = (mint) => {
    const t = tokens.find((x) => x.mint === mint);
    return t ? t.symbol || String(mint).slice(0, 6) + "\u2026" : String(mint).slice(0, 6) + "\u2026";
  };
  // The program holds more room accounts than rooms: two rooms also have a second, delegate
  // account written by PrepareDelegateRoom. One row per room, keeping the first account in the
  // read, which is the account the room page opens, so a row and the page it links to agree.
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
  const newest = (g) => Math.max(0, ...g.rooms.map((r) => Number(r.opened_at) || 0), ...g.verdicts.map((v) => Number(v.closed_at) || 0));
  const listInner = [...byMint.values()]
    .sort((a, b) => newest(b) - newest(a))
    .map(({ mint, rooms: rs, verdicts: vs }) => {
      const sorted = rs.slice().sort((a, b) => b.opened_at - a.opened_at);
      const rows = sorted
        .map((r, i) => {
          const when = Number(r.opened_at) ? new Date(r.opened_at * 1000).toISOString().slice(0, 10) : "not started";
          // Same rule as the live list: the row stays, the verdict figures do not.
          if (placeholderHashPrefix(r.evidence_hash) !== null) {
            return `<div class="row"><div class="rk">${String(i + 1).padStart(2, "0")}</div>
      <div><div class="tk"><a href="/room/${mint}/${r.room_id}/">${symOf(mint)} &middot; room ${r.room_id}</a></div>
      <div class="rmeta">${MODE_NAMES[r.mode] || "mode " + r.mode} &middot; opened ${when} &middot; not published by this build</div></div>
      <div class="sc"></div></div>`;
          }
          const v = vs.find((x) => String(x.room_id) === String(r.room_id)) || null;
          // A closed room is not one state: a window can close with no seat voting, or with votes
          // cast and no record because the seated wallet never sent one. The prerendered docket has
          // to draw the same distinction the live page draws, or the two disagree about one room.
          const over = Number(r.state) >= 2 || (Number(r.window_end) > 0 && Number(r.window_end) + 5 < Math.floor(Date.now() / 1000));
          const votes = (Array.isArray(r.seats) ? r.seats : []).filter((x) => x && (x.verdict === 1 || x.verdict === 2)).length;
          const closedWord = votes ? `closed &middot; ${votes} vote${votes === 1 ? "" : "s"}` : "closed &middot; no votes";
          const verdictBit = v
            ? `${v.mode === 1 ? "practice record" : "public record"} &middot; ${v.rug_votes} rug / ${v.real_votes} real &middot; ${(v.split_bps / 100).toFixed(2)}% split &middot; ${v.dissent} dissent`
            : over
            ? "no record"
            : "no votes yet";
          const word = v ? (v.rug_votes === v.real_votes ? "split" : v.rug_votes > v.real_votes ? "rug" : "real") : over ? "no record" : "open";
          const stateLabel = over && Number(r.state) < 2 ? closedWord : STATE_NAMES[r.state] || "state " + r.state;
          return `<div class="row"><div class="rk">${String(i + 1).padStart(2, "0")}</div>
      <div><div class="tk"><a href="/room/${mint}/${r.room_id}/">${symOf(mint)} &middot; room ${r.room_id}</a></div>
      <div class="rmeta">${stateLabel} &middot; ${MODE_NAMES[r.mode] || "mode " + r.mode} &middot; opened ${when} &middot; ${verdictBit}</div></div>
      <div class="sc">${word}</div></div>`;
        })
        .join("");
      return `<div class="rg"><span>${symOf(mint)}</span><span>${sorted.length} room${sorted.length === 1 ? "" : "s"}${vs.length ? ` &middot; ${vs.length} with a verdict` : ""}</span></div>${rows}`;
    })
    .join("");
  const inner =
    listInner +
    (delegateCopies > 0
      ? `<div class="note">The program holds ${rooms.length} room accounts for these ${uniqueRooms.length} rooms: ${delegateCopies === 1 ? "one room also has" : `${delegateCopies} rooms also have`} a second, delegate account on chain, written by the program's PrepareDelegateRoom instruction. This list shows each room once, and each row opens the same account the room page opens: the first the program lists for that room id.</div>`
      : "");
  let h = fs.readFileSync(abs("room/index.html"), "utf8");
  h = replaceListInner(h, "rooms-list", inner);
  h = h.replace(/<span id="rooms-read-at">[^<]*<\/span>/, `<span id="rooms-read-at">${uniqueRooms.length} rooms &middot; ${verdicts.length} verdicts &middot; read ${at}</span>`);
  write("room/index.html", h);
  // The fragment this page used to fetch at build time. It is still served, so it is written from
  // the same deduped list and says in its own first line what it is and how many rooms it holds:
  // a reader without JavaScript must not meet 14 rows against a stamp of 90.
  write(
    "data/rooms.txt",
    `<div class="note">A build-time copy of the docket, written when this build ran: ${uniqueRooms.length} room${uniqueRooms.length === 1 ? "" : "s"} from ${rooms.length} room account${rooms.length === 1 ? "" : "s"}${verdicts.length ? `, ${verdicts.length} with a verdict` : ""}. The page at /room/ reads the cluster when it opens and is not this file.</div>\n${inner}\n`
  );
  summary.push(`docket: ${uniqueRooms.length} room(s) from ${rooms.length} room account(s) across ${byMint.size} mint(s), ${verdicts.length} verdict(s)`);
}

// D5: one rule-set label everywhere. The label is the payload's own string; a version byte read
// from an account is printed as a byte, never as a second version of the same thing.
{
  const spec = (tokens.find((t) => t && t.rule_set_version) || {}).rule_set_version || null;
  if (spec) {
    const pages = [
      "index.html",
      "record/index.html",
      "reader/index.html",
      "ledger/index.html",
      "how/index.html",
      "check/index.html",
      "room/index.html",
    ];
    let changed = 0;
    for (const f of pages) {
      let h = fs.readFileSync(abs(f), "utf8");
      const before = h;
      h = h.replace(/rule set v1\.8/g, `rule set ${spec}`);
      h = h.replace(
        /One set, three names: the program stores version <span class="mono">1<\/span>, the payload carries <span class="mono">spec-v1\.7<\/span>, and this page and the card print <span class="mono">v1\.8<\/span>\./,
        `One rule set, named twice: the program stores version byte <span class="mono">1</span> in each verdict account, and the payloads this build serves carry <span class="mono">${spec}</span>. This page and the card print the payload's own string, so no page invents a second label.`
      );
      h = h.replace(
        /rule set (spec-[^ ·<]+) · program stores 1 · payload spec-v1\.7/g,
        "rule set $1 · program version byte 1"
      );
      if (h !== before) {
        write(f, h);
        changed++;
      }
    }
    if (changed) summary.push(`rule set label: ${spec} on ${changed} page(s)`);
  }
}
summary.push(`link cards: ${Object.keys(cards.rooms).length} room(s), ${Object.keys(cards.players).length} player(s)`);

console.log(`prerender: wrote ${tokens.length} check page(s), ${tokens.length} verdict endpoint(s), badges, from a chain read at ${at}`);
for (const line of summary) console.log("  " + line);
