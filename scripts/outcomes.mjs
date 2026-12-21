// Collect the 24 hour outcome for every closed room, once, at or after its 24 hour point.
//
// Run before prerender. It never overwrites a measurement it already holds, never measures a
// room before its point, and never fills a missing price from another source. Everything it
// cannot measure is written down with the reason, so a page can say "not measured" and why
// instead of inventing a number.
import fs from "node:fs";
import path from "node:path";
import { loadProgramAccounts, MODE_NAMES } from "../record.js";
import { OUTCOME_HORIZON_HOURS, OUTCOME_TOLERANCE_MIN, placeholderHashPrefix } from "../outcomes.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const abs = (p) => path.join(ROOT, p);
const readJson = (p, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(abs(p), "utf8"));
  } catch (e) {
    return fallback;
  }
};
const iso = (sec) => (sec === null || sec === undefined ? null : new Date(Number(sec) * 1000).toISOString());

// The score's own price call lives in one module so the collector, the scorer and the worked
// example cannot drift onto different endpoints.
import { priceNow } from "./cgprice.mjs";

const [verdicts, rooms] = await Promise.all([loadProgramAccounts([228, 212]), loadProgramAccounts(518)]);
const previous = readJson("data/outcomes.json", { records: [] });
const byKey = new Map((previous.records || []).map((r) => [r.key, r]));
const now = Date.now();
const records = [];
const notes = [];

// The chain census. The records below are rooms WITH a verdict account; the program also
// holds closed rooms that never got one. Both numbers are published so the page can say
// exactly what its list is a subset of, instead of calling its own length "on chain".
const closedRooms = rooms.filter((a) => Number(a.rec.state) === 3);
const verdictKeys = new Set(verdicts.map((v) => `${v.rec.mint}:${v.rec.room_id}`));
const closedWithoutVerdict = closedRooms
  .filter((a) => !verdictKeys.has(`${a.rec.mint}:${a.rec.room_id}`))
  .map((a) => ({ room_id: String(a.rec.room_id), mint: a.rec.mint, address: a.address }));
// Rooms whose evidence hash is a placeholder (the same hex digit repeated) were written by the
// project's own scripts to exercise the flow, not as results. They are dropped here, in the
// collector, so this file does not carry them at all: no count above includes them and no page
// has to name them. The placeholder is written into the room when it opens and the verdict
// carries whatever hash the close used, so both accounts are checked.
const roomByKey = new Map(rooms.map((a) => [`${a.rec.mint}:${a.rec.room_id}`, a.rec]));
const testKeys = new Set(
  verdicts
    .filter((v) => {
      const room = roomByKey.get(`${v.rec.mint}:${v.rec.room_id}`) || null;
      return [String(v.rec.evidence_hash || ""), String((room && room.evidence_hash) || "")]
        .some((h) => placeholderHashPrefix(h) !== null);
    })
    .map((v) => `${v.rec.mint}:${v.rec.room_id}`)
);
// A record on a token outside this build's seven cases is still a real record, and the tally says
// how many of the listed rooms sit on the case mints, so its number cannot be read as more than it
// is.
const caseMints = new Set((readJson("data/tokens.json", []) || []).map((t) => t.mint).filter(Boolean));
const census = {
  program: "98zjy28piQGP7cZqgZqoS3s6WaM1xyLwGryGUAbVqzys",
  rpc: "https://api.devnet.solana.com",
  read_at: new Date().toISOString(),
  // room_accounts counts every room account the program holds. Two rooms also have a second,
  // delegate account written by PrepareDelegateRoom, so the number of rooms those accounts
  // describe is smaller. The docket prints rooms_listed; this file names both so neither number
  // can be read as the other.
  room_accounts: rooms.length,
  rooms_listed: new Set(rooms.map((r) => `${r.rec.mint}:${r.rec.room_id}`)).size,
  closed_rooms: closedRooms.length,
  closed_with_verdict: closedRooms.length - closedWithoutVerdict.length,
  closed_without_verdict: closedWithoutVerdict,
  // Counted, not listed: the page accounts for the gap between this list and the closed-room
  // total without printing any of their hashes.
  closed_unpublished_placeholder: testKeys.size,
  listed_on_case_mints: verdicts.filter((v) => caseMints.has(v.rec.mint) && !testKeys.has(`${v.rec.mint}:${v.rec.room_id}`)).length,
};

for (const v of verdicts) {
  const rec = v.rec;
  const key = `${rec.mint}:${rec.room_id}`;
  if (testKeys.has(key)) continue;
  const room = rooms.find((a) => a.rec.mint === rec.mint && a.rec.room_id === rec.room_id) || null;
  const closedAt = iso(rec.closed_at);
  const openAt = room ? iso(room.rec.window_start) : null;
  const dueAt = new Date(Number(rec.closed_at) * 1000 + OUTCOME_HORIZON_HOURS * 3600 * 1000).toISOString();

  // The baseline is the payload the room was opened with, printed with its own fetch time.
  const payload = rec.evidence_hash ? readJson(`data/payloads/${rec.evidence_hash}.json`, null) : null;
  const baseline = payload
    ? {
        price_usd: typeof payload.price_usd === "number" ? payload.price_usd : null,
        price_as_of: payload.price_as_of || payload.fetched_at || null,
        fetched_at: payload.fetched_at || null,
        coingecko_id: payload.coingecko_id || null,
        evidence_hash: rec.evidence_hash,
      }
    : null;
  const gapMin =
    baseline && baseline.price_as_of && openAt
      ? Math.round((new Date(openAt).getTime() - new Date(baseline.price_as_of).getTime()) / 60000)
      : null;

  // WHICH FIELD DECIDES A RESULT: split_bps in the verdict account (the two bytes /room/ prints
  // as its own source) is authoritative. 5000 bps is a tie, and a tie is SPLIT, never REAL: the
  // vote counts are what split_bps was written from, so they are only a fallback when the field
  // is absent. This file and /room/ now read the same field and print the same word, so a data
  // consumer and a page reader cannot be told two different things about one room.
  const hasBps = rec.split_bps !== undefined && rec.split_bps !== null;
  const split = hasBps ? Number(rec.split_bps) === 5000 : Number(rec.rug_votes) === Number(rec.real_votes);
  const verdict = split ? "SPLIT" : Number(rec.rug_votes) > Number(rec.real_votes) ? "RUG" : "REAL";

  let entry = byKey.get(key) || {
    key,
    mint: rec.mint,
    room_id: rec.room_id,
    verdict_address: v.address,
    mode: MODE_NAMES[rec.mode] || String(rec.mode),
    votes: { rug: rec.rug_votes, real: rec.real_votes },
    split,
    verdict,
    closed_at: closedAt,
    open_at: openAt,
    due_at: dueAt,
    baseline,
    baseline_gap_minutes: gapMin,
    measurement: null,
    not_measured_reason: null,
    correct: null,
  };
  // A room's facts can be re-read every build; the measurement, once taken, is never redone.
  entry.closed_at = closedAt;
  entry.open_at = openAt;
  entry.due_at = dueAt;
  entry.baseline = baseline;
  entry.baseline_gap_minutes = gapMin;
  entry.split = split;
  entry.verdict = verdict;
  // The mode NAME is recomputed on every run, so a rename in MODE_NAMES reaches every record
  // instead of leaving old rows saying "live" while the pages say "public".
  entry.mode = MODE_NAMES[rec.mode] || String(rec.mode);

  if (!entry.measurement) {
    if (!payload) {
      entry.not_measured_reason = `the payload this room was opened with (${String(rec.evidence_hash).slice(0, 12)}…) is not in this build's archive, so there is no baseline price to compare against`;
    } else if (!baseline || baseline.price_usd === null) {
      entry.not_measured_reason = "the payload behind this room carries no price, so there is no baseline to compare against";
    } else if (!baseline.coingecko_id) {
      entry.not_measured_reason = "the payload behind this room carries no CoinGecko id, so the same price source cannot be asked for it";
    } else if (now < new Date(dueAt).getTime()) {
      entry.not_measured_reason = null; // still waiting for the point; the page says when it is
    } else {
      try {
        const p = await priceNow(baseline.coingecko_id);
        const measuredAt = new Date().toISOString();
        const offset = Math.round((new Date(measuredAt).getTime() - new Date(dueAt).getTime()) / 60000);
        // A split room has no winner for the 24 hour rule to test, so nothing is marked
        // right or wrong for it: the measurement is shown and the room stays out of the tally.
        const correct =
          verdict === "SPLIT"
            ? null
            : verdict === "RUG"
              ? p.price_usd < baseline.price_usd
              : p.price_usd >= baseline.price_usd;
        entry.measurement = {
          price_usd: p.price_usd,
          measured_at: measuredAt,
          source_url: p.source_url,
          offset_minutes: offset,
          within_tolerance: offset <= OUTCOME_TOLERANCE_MIN,
        };
        entry.correct = correct;
        entry.not_measured_reason = null;
        notes.push(`measured ${key}: ${verdict} ${correct ? "right" : "wrong"} at ${offset} min`);
      } catch (e) {
        entry.not_measured_reason = `the price could not be fetched from CoinGecko at ${new Date().toISOString()} (${String(
          (e && e.message) || e
        )})`;
        notes.push(`no price for ${key}: ${String((e && e.message) || e)}`);
      }
    }
  }
  records.push(entry);
}

records.sort((a, b) => new Date(a.closed_at) - new Date(b.closed_at));
fs.writeFileSync(
  abs("data/outcomes.json"),
  JSON.stringify(
    {
      generated_at: new Date().toISOString(),
      horizon_hours: OUTCOME_HORIZON_HOURS,
      tolerance_minutes: OUTCOME_TOLERANCE_MIN,
      // Which field decides a verdict is stated in the file, not only in the code.
      verdict_field: "split_bps in the verdict account (5000 = split); vote counts are a fallback when the field is absent",
      census,
      records,
    },
    null,
    1
  )
);
console.log(
  `outcomes: ${records.length} room(s) with a verdict, ${records.filter((r) => r.measurement).length} measured, ${records.filter((r) => !r.measurement && !r.not_measured_reason).length} waiting for their point; chain holds ${census.closed_rooms} closed room(s), ${census.closed_without_verdict.length} of them without a verdict account`
);
for (const n of notes) console.log("  " + n);
