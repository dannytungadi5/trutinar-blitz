// The record block for /check/<mint>: what the chain holds for this mint, printed
// before any evidence payload. The prerendered page and the client app both import
// this, so the order can never drift between them.
//
// Order on the page: verdict, then rooms, then the payload, then an empty state that
// only appears when all three are genuinely absent.
//
// Two reads can sit behind one page, and they are not the same age: the verdict is
// re-read from its own account, while the room list comes from the index this build
// read from the cluster. Each block names the read behind it instead of letting the
// page imply both were live.
import { esc, scoreAtOpen } from "./foundation.js";

const MODE = { 0: "live", 1: "practice", 2: "solo" };
const ST = { 0: "open", 1: "live", 2: "closing", 3: "recorded" };
const stamp = (v) => {
  if (v === null || v === undefined || v === "") return "";
  const t = typeof v === "number" ? new Date(v * 1000) : new Date(v);
  if (Number.isNaN(t.getTime())) return "";
  return t.toISOString().replace(".000Z", "Z");
};

const row = (k, v) => `<div class="recrow"><span>${esc(k)}</span><span>${v}</span></div>`;

/** True when there is any on-chain record to print for this mint. */
export function hasRecord(verdicts = [], rooms = []) {
  return Boolean((verdicts && verdicts.length) || (rooms && rooms.length));
}

/**
 * A window printed from two timestamps. A room that has not started stores zeros, and a zero
 * formatted as a date reads 1970-01-01, which is a date the room never had. So zero says
 * "not started" and only a real timestamp is printed as one.
 */
export function windowText(start, end) {
  const s = Number(start) || 0;
  const e = Number(end) || 0;
  const iso = (sec) => new Date(sec * 1000).toISOString();
  if (!s && !e) return "not started";
  if (!s) return `not started → ${iso(e)}`;
  if (!e) return `${iso(s)} → not set`;
  return `${iso(s)} → ${iso(e)}`;
}

export function recordBlock({
  mint,
  verdicts = [],
  rooms = [],
  roomLimit = 8,
  indexAt = null, // when the build read the index behind a snapshot room list
  hideAtOpen = false, // /check carries one number only: the payload it serves, not the room's
  roomsAt = null, // when this page read the rooms from devnet itself
  verdictAt = null, // when this page read the verdicts from devnet itself
  pageGenerated = null, // when this page was generated from a build read, so it cannot re-read
}) {
  // One definition of "record", used by every page: a verdict written on chain is a record.
  // A record from a room with two real seats is a public record. A round that ended with one
  // seat is written as practice and is a record too, marked practice. Nothing is filtered out
  // of "latest": the newest verdict is printed whatever its mode, and when it is a practice
  // record the newest public record is named beside it instead of being quietly substituted.
  const all = (verdicts || []).slice().sort((a, b) => b.closed_at - a.closed_at);
  const isPublicRecord = (v) => v.mode !== 1 && (v.player_count == null || v.player_count >= 2);
  const latest = all[0] || null;
  const latestPublic = all.find(isPublicRecord) || null;
  const practice = all.filter((v) => !isPublicRecord(v));
  const rs = (rooms || []).slice().sort((a, b) => b.opened_at - a.opened_at);
  const shown = rs.slice(0, roomLimit);
  const rest = rs.length - shown.length;
  if (!latest && !practice.length && !rs.length) return "";

  // Every record this build can show was written in a devnet demo room. The strip
  // keeps a demo verdict from reading as an assessment of the token on mainnet.
  const demoStrip = `<div class="demostrip">Demo room on devnet · this verdict is a player's assessment from public data, not a finding of fact</div>`;

  let verdict;
  if (latest) {
    const score = scoreAtOpen(latest.fragility_at_open);
    const votesKnown = latest.rug_votes != null && latest.real_votes != null;
    const tie = latest.split_bps === 5000;
    const head = !votesKnown ? "VERDICT RECORDED" : tie ? "TIED" : latest.rug_votes > latest.real_votes ? "RUG" : "REAL";
    const votes = votesKnown ? ` · ${latest.rug_votes} rug / ${latest.real_votes} real` : "";
    const addr = latest.address ? latest.address.slice(0, 10) + "…" : "on devnet";
    const whenRead = pageGenerated
      ? ` Every account for this mint was read from devnet at ${esc(stamp(pageGenerated))}, when this page was generated. This page is a snapshot of that read, not a live one: a verdict written after it is not here, and nothing on this page re-reads devnet.`
      : verdictAt
      ? ` Every account for this mint was read from devnet when this page was served, at ${esc(stamp(verdictAt))}, and the newest one is the verdict above.`
      : ` This read is the snapshot the build took${indexAt ? ` at ${esc(stamp(indexAt))}` : ""}, not a live read: a verdict written after it would not be here. The page reads devnet itself when JavaScript runs.`;
    verdict = `
      <div class="rechead">${verdictAt ? "Latest record" : "Record in the build read"} <span class="badge ${verdictAt ? "drawn" : "nodraw"}">${verdictAt ? "recorded" : "build snapshot"} · ${esc(MODE[latest.mode] || "mode " + latest.mode)}</span></div>
      <div class="recbig">${esc(head)}${esc(votes)}</div>
      <div class="mono" style="font-size:11.5px;color:#6B7280;margin-bottom:10px">closed ${esc(stamp(latest.closed_at))} · room ${esc(String(latest.room_id))} · ${esc(MODE[latest.mode] || "mode " + latest.mode)}</div>
      ${row("split", (latest.split_bps / 100).toFixed(2) + "%")}
      ${votesKnown ? row("players", String(latest.player_count ?? "not recorded")) : ""}
      ${votesKnown ? row("dissent", String(latest.dissent)) : ""}
      ${hideAtOpen ? "" : row("fragility at open", score.value === null ? esc(score.reason) : score.value.toFixed(1))}
      ${row("room record", `<a class="mono" href="/room/${esc(mint)}/${esc(String(latest.room_id))}">room ${esc(String(latest.room_id))}</a>`)}
      ${latestPublic && latestPublic !== latest ? row("latest public record", `<a class="mono" href="/room/${esc(mint)}/${esc(String(latestPublic.room_id))}">room ${esc(String(latestPublic.room_id))}</a> · closed ${esc(stamp(latestPublic.closed_at))}`) : ""}
      ${latest.mode === 1 ? `<div class="note">This newest record is a practice round: the verdict account's mode byte says practice. It is a record on devnet like any other. Practice arrives two ways, a room opened as practice or a round that closed with one seat, so the byte alone does not say how many seats voted; the player count above does. A public record is one written by a room with two or more seats that voted${latestPublic ? "" : ", and this mint has none yet"}.</div>` : ""}
      <div class="note">Read from the verdict account <span class="mono">${esc(addr)}</span>. Every number above is decoded from that account's bytes, not recomputed from anything else.${whenRead}${votesKnown ? "" : " The vote counts could not be re-read just now, so they are left out rather than guessed."}</div>`;
  } else {
    verdict = `<div class="rechead">No verdict yet <span class="badge nodraw">open case</span></div>
      <div class="note">No room has closed on this mint, so there is no verdict account to read. That is a statement about this mint's rooms, not about the token.</div>`;
  }

  // The practice marker comes from the verdict when one exists, because the program writes a
  // one-player round's verdict as practice even when its room was opened as a public room. The
  // room account is the fallback for a room with no verdict yet.
  const verdictModeFor = new Map();
  for (const v of all) {
    const key = String(v.room_id);
    if (!verdictModeFor.has(key)) verdictModeFor.set(key, v.mode);
  }
  const modeOfRow = (r) => (verdictModeFor.has(String(r.room_id)) ? verdictModeFor.get(String(r.room_id)) : r.mode);

  const roomsHtml = shown.length
    ? shown
        .map((r) =>
          row(
            `room ${r.room_id}`,
            `<a class="mono" href="/room/${esc(mint)}/${esc(String(r.room_id))}">${esc(ST[r.state] || "state " + r.state)}${modeOfRow(r) === 1 ? " · practice" : ""}</a>`
          )
        )
        .join("") + (rest > 0 ? `<div class="note">and ${rest} more room${rest === 1 ? "" : "s"} on this mint.</div>` : "")
    : `<div class="note">No room accounts for this mint in the index this build read.</div>`;

  const indexLine = pageGenerated
    ? `<div class="note">The room list was read from devnet at ${esc(stamp(pageGenerated))}, when this page was generated, and this page does not re-read it. Each room page re-reads its own account before it prints a number.</div>`
    : roomsAt
    ? `<div class="note">Read from devnet when this page was served, at ${esc(stamp(roomsAt))}. Each room page re-reads its own account before it prints a number.</div>`
    : `<div class="note">This list and its count come from the index the build read from the cluster${indexAt ? ` at ${esc(stamp(indexAt))}` : ""}, not from a live read. Each room page re-reads its own account before it prints a number, and a room opened after that read is not in this list.</div>`;
  const countNote = roomsAt
    ? `read from devnet ${esc(stamp(roomsAt))}`
    : indexAt
    ? `build index read ${esc(stamp(indexAt))}`
    : "";

  // Practice rounds can sit beside a real record. Say so where the rooms are listed, so a
  // reader who sees one below knows why it is not the verdict above.
  const practiceNote =
    latest && practice.length
      ? `<div class="note">${practice.length} practice record${practice.length === 1 ? "" : "s"} on devnet for this mint: records whose mode byte says practice, which is a room opened as practice or a round that closed with one seat. Each one is a real record on devnet, and each is reachable from its own room page below.</div>`
      : "";

  return demoStrip + `${verdict}
    <div class="h2" style="margin-top:22px">Rooms for this mint<span>${rs.length} account${rs.length === 1 ? "" : "s"}${countNote ? ` · ${countNote}` : ""}</span></div>
    ${roomsHtml}
    ${practiceNote}
    ${indexLine}`;
}

/** Only for a mint with no verdict, no room and no payload: all three were checked. */
export function emptyBlock({ mint }) {
  return `<div class="rechead">Nothing on devnet for this mint yet</div>
    <div class="note">No verdict account, no room account and no evidence payload for <span class="mono">${esc(mint)}</span>. The three checks are what this page does; an empty page here means the program has never seen this mint, not that the token is safe.</div>
    <div class="note">A record for this mint is written when its room closes, at a fixed address derived from the mint and the room number, so this page can name it before the ruling exists.</div>`;
}
