// The outcome record: what happened to the price 24 hours after each closed room.
//
// This is a fact about the token, not a score of the player, and nobody is ranked with it.
// The rule is fixed: the horizon is exactly 24 hours after the close time the record carries;
// the price is read once, at or after that moment, from the same CoinGecko endpoint and the
// same coin id the fragility score uses, and the fetch time and URL are stored with it; the
// comparison is against the price in the evidence payload the room was opened with, which is
// a fetch time of its own and is printed as such, never called the price at the open second.
// RUG is right if the 24 hour price is lower, REAL is right if it is the same or higher.
// A split room is shown and left out of the tally; its result is SPLIT, taken from split_bps in
// the verdict account, which is the same field /room/ prints, so the data file and the page cannot
// disagree about a tie. A measurement inside the tolerance counts;
// a later one is shown with its real offset and left out. Where there is no price, the line
// says "not measured" and why, and nothing is inferred or filled from another source.
export const OUTCOME_TOLERANCE_MIN = 60;

/* Whether a measurement counts is a fact about its offset and the window, not about a flag stored
   next to it: a data file that says "within tolerance" about itself is not evidence. The flag is
   only used when the offset is missing. */
export function withinTolerance(m) {
  if (!m) return false;
  return typeof m.offset_minutes === "number" ? m.offset_minutes <= OUTCOME_TOLERANCE_MIN : !!m.within_tolerance;
}

export const OUTCOME_HORIZON_HOURS = 24;

const iso = (s) => (s ? String(s) : "unknown time");
const usd = (n) => (typeof n === "number" ? "$" + n.toPrecision(6) : "no price");

/**
 * A placeholder evidence hash is the mark of a room the project's own scripts opened to exercise
 * the flow: the hash is not a hash of anything, it is a short pattern repeated to fill 32 bytes.
 * The ones on chain are aaaa…, cccc…, dede… and 1111…, so the test is a repeated unit of 1, 2 or 4
 * hex characters filling the first eight, which a real sha256 never is by accident.
 */
export function placeholderHashPrefix(hash) {
  const s = String(hash || "").slice(0, 8).toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(s)) return null;
  // All zeroes is a field that was never written, which is what every open room carries. It is
  // not a placeholder, and treating it as one flagged 39 real rooms in the docket.
  if (s === "00000000") return null;
  for (const unit of [1, 2, 4]) {
    const u = s.slice(0, unit);
    if (u.repeat(8 / unit) === s) return s;
  }
  return null;
}

export function outcomeLineHTML(rec) {
  if (!rec) return "";
  const split = !!rec.split;
  const m = rec.measurement;
  const head = `<strong>Outcome, 24 h after close</strong> `;
  const splitNote = split ? ` Split room (${rec.votes.rug} rug / ${rec.votes.real} real): shown, not counted in the tally.` : "";

  if (!m) {
    // A point that has passed is not a measurement that is coming. Say which one it is, so no page
    // can read as though a measurement is on its way when the window for one has already closed.
    const dueMs = rec.due_at ? new Date(rec.due_at).getTime() : null;
    const pastPoint =
      dueMs !== null && Number.isFinite(dueMs) && Date.now() > dueMs + OUTCOME_TOLERANCE_MIN * 60000;
    const reason = rec.not_measured_reason
      ? `Not measured: ${rec.not_measured_reason}.`
      : pastPoint
        ? `Not measured: the 24 hour point was ${iso(rec.due_at)}, nothing measured it inside the ${OUTCOME_TOLERANCE_MIN} minute window, and a measurement taken now would be shown here but would not count toward the tally.`
        : `Not measured yet. The 24 hour point is ${iso(rec.due_at)}, and the price is read once from CoinGecko at or after that moment.`;
    return `<div class="note outcome">${head}${reason}${splitNote}</div>`;
  }

  if (rec.verdict === "SPLIT") {
    // No winner, so the 24 hour rule has nothing to be right about. Say that rather than pick a side.
    // A split room can still carry a measurement (the collector read a price anyway), and the tally
    // counts that reading by its tolerance. Printing only the split would leave this page telling a
    // different story from the tally about the same room, so both facts are printed here.
    const splitLine = `${head}No winner to test: the room split (${rec.votes.rug} rug / ${rec.votes.real} real, split_bps 5000), so the 24 hour rule does not apply and this room stays out of the tally.`;
    const measuredLine = m
      ? ` A price was still read for it: ${usd(m.price_usd)} at ${iso(m.measured_at)}, ${m.offset_minutes} min after the point, ${
          withinTolerance(m)
            ? `inside the ${OUTCOME_TOLERANCE_MIN} minute window`
            : `outside the ${OUTCOME_TOLERANCE_MIN} minute window, so it is shown and not counted in the tally`
        }.`
      : splitNote;
    return `<div class="note outcome">${splitLine}${measuredLine}</div>`;
  }
  const verdict = rec.verdict === "RUG" ? "RUG" : "REAL";
  const word = rec.correct ? "was right" : "was wrong";
  const cmp = verdict === "RUG" ? "lower than" : rec.correct ? "the same as or higher than" : "not the same as or higher than";
  const offset = rec.measurement.offset_minutes;
  const tol = withinTolerance(rec.measurement)
    ? `${offset} min after the point`
    : `${offset} min after the point, outside the ${OUTCOME_TOLERANCE_MIN} minute window, so it is shown and not counted in the tally`;
  // The gap between the payload fetch and the room opening is printed when it is known. When it is
  // not, the clause is dropped rather than filled with a word: a page whose job is proving a
  // measurement must not print "null" or "unknown" where a number belongs.
  const gap = rec.baseline_gap_minutes;
  const gapClause = typeof gap === "number" && Number.isFinite(gap) ? `, ${gap} min before the room opened` : "";
  return `<div class="note outcome">${head}${verdict} ${word}: the price was ${usd(
    m.price_usd
  )} at ${iso(m.measured_at)} (${tol}), ${cmp} ${usd(rec.baseline.price_usd)} in the payload the room was opened with, fetched ${iso(
    rec.baseline.price_as_of
  )}${gapClause}. Read from ${m.source_url}${splitNote}</div>`;
}

/**
 * The worked example of the two rules, rendered from data/rule-example.json. It is labelled as an
 * example everywhere, because the room it uses has not reached its 24 hour point: what it proves is
 * that the rules fire on a real price pair, not that any outcome has been measured.
 */
/**
 * The outcome lines for one token. Rooms whose payload is missing from this build's archive are
 * grouped into a single line with a count: the reason is identical for every one of them, and
 * printing it ten times reads like a broken page. The room ids stay available under the line, so
 * nothing is hidden. Every other room keeps its own line.
 */
export function outcomeLinesHTML(records = []) {
  const noArchive = (r) => !r.measurement && !!r.not_measured_reason;
  const lines = records.filter((r) => !noArchive(r)).map((r) => outcomeLineHTML(r));
  const grouped = records.filter(noArchive);
  if (grouped.length) {
    const splitCount = grouped.filter((r) => r.split).length;
    const ids = grouped.map((r) => `<span class="mono">${r.room_id}</span>`).join(", ");
    lines.push(
      `<div class="note outcome"><strong>Outcome, 24 h after close</strong> ${grouped.length} room(s) cannot be measured: the payload each one was opened with is not in this build's archive, so there is no baseline price to compare against.${splitCount ? ` ${splitCount} of them split, so they stay out of the tally anyway.` : ""} <details><summary>the room ids</summary>${ids}</details></div>`
    );
  }
  return lines.join("");
}

export function ruleExampleHTML(ex) {
  if (!ex || !ex.room || !ex.baseline || !ex.later_price) return "";
  const b = ex.baseline;
  const l = ex.later_price;
  const r = ex.rules || {};
  const esc = (v) => String(v === undefined || v === null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const money = (n) => (typeof n === "number" ? "$" + n.toPrecision(6) : "no price");
  return `<h2 id="rule-example">Worked example: the two rules, on a real room</h2>
<div class="note"><strong>This is an example, not an outcome.</strong> ${esc(ex.why_not_an_outcome || "")}</div>
<div class="note"><strong>The pair.</strong> Room ${esc(ex.room.room_id)} on ${esc(
    String(ex.room.mint).slice(0, 6)
  )}…${esc(String(ex.room.mint).slice(-4))}, closed ${esc(ex.room.closed_at)}, result ${esc(
    ex.room.verdict
  )}. Baseline ${money(b.price_usd)}, fetched ${esc(b.price_as_of)} from <span class="mono">data/payloads/${esc(
    b.evidence_hash || ""
  )}.json</span>, the archived payload this room committed to as its evidence hash (<span class="mono">${esc(
    String(b.evidence_hash || "").slice(0, 12)
  )}…</span>). Later price ${money(
    l.price_usd
  )}, fetched ${esc(l.fetched_at)} from <span class="mono">${esc(l.source_url)}</span>, the same <span class="mono">coins/markets</span> call the score uses for this coin id.</div>
<div class="cg-attr"><a href="https://www.coingecko.com" target="_blank" rel="noopener" title="CoinGecko"><img src="/img/coingecko-logo.svg" alt="CoinGecko" height="16" width="96"></a><span>Price data provided by CoinGecko</span></div>
<div class="note"><strong>What the rules say about that pair.</strong> RUG is right when the later price is lower than the baseline, REAL is right when it is the same or higher. Here ${esc(
    r.arithmetic
  )}, so the rule marks <strong>${esc(r.rule_marks_correct)}</strong> right and <strong>${esc(
    r.rule_marks_wrong
  )}</strong> wrong for this pair. Both directions are the rule from the method paragraph above, applied to two numbers that are printed here.</div>
<div class="note"><strong>How to check it yourself.</strong> Run <span class="mono">${esc(
    (ex.how_to_check || {}).request
  )}</span> (or the same URL on <span class="mono">api.coingecko.com</span> without a key), read <span class="mono">current_price</span> from the first element, and compare it with the baseline above: if it is lower the rule marks RUG right, otherwise REAL. Nothing here depends on this site: both numbers come from CoinGecko and the evidence hash is the one the room account stores.</div>`;
}

export function tallyHTML(records = [], generatedAt = null, census = null) {
  const measured = records.filter((r) => r.measurement);
  const counted = measured.filter((r) => withinTolerance(r.measurement) && !r.split);
  const right = counted.filter((r) => r.correct === true).length;
  const wrong = counted.filter((r) => r.correct === false).length;
  const splitShown = measured.filter((r) => r.split).length;
  const outside = measured.filter((r) => !withinTolerance(r.measurement)).length;
  const pending = records.filter((r) => !r.measurement && !r.not_measured_reason).length;
  const unmeasured = records.filter((r) => r.not_measured_reason).length;
  const closes = records.map((r) => r.closed_at).filter(Boolean).sort();
  const range = closes.length ? `${iso(closes[0])} to ${iso(closes[closes.length - 1])}` : "no closed room yet";

  // What this list IS, said before the counts, so no number here claims to be the chain's total.
  const basis = census && census.closed_rooms
    ? `This list is the ${records.length} room(s) with a verdict account that this build collected: ${
        census.listed_on_case_mints == null ? "an unknown number of them" : census.listed_on_case_mints
      } on the seven case mints, and ${
        census.listed_on_case_mints == null ? "the rest" : records.length - census.listed_on_case_mints
      } on other tokens that players opened rooms on. The program holds ${census.closed_rooms} closed room account(s) at ${iso(
        census.read_at
      )}, read from ${census.rpc}.`
    : `${records.length} room(s) with a verdict account are listed here; this build has no chain census for the closed-room total.`;
  // Every number on this page has to reconcile with every other. The gap between the closed-room
  // total and this list is stated, in one sentence, without printing a hash: four room accounts
  // written during testing carry a placeholder evidence hash and are not published as results.
  const unpublishedLine =
    census && census.closed_unpublished_placeholder
      ? ` ${census.closed_unpublished_placeholder} of those ${census.closed_rooms} closed room accounts carry a placeholder evidence hash written during testing, so this build does not publish them as results, which is why this list holds ${records.length}.`
      : "";
  // A zero has to be readable as "nothing has come due", not as "the tool is broken". The point it
  // names has to be one this list can actually measure: a room with no archived baseline never can
  // be, and naming such a point told a reader the measurement had failed.
  const canBeMeasured = (r) => !!(r.baseline && typeof r.baseline.price_usd === "number");
  const firstMeasurable = records
    .filter((r) => canBeMeasured(r) && r.due_at)
    .map((r) => r.due_at)
    .sort()[0];
  const neverMeasurable = records.filter((r) => !canBeMeasured(r)).length;
  // Printed only while nothing is counted: once a measurement lands, a sentence explaining a zero
  // would sit next to a tally that is no longer zero.
  const zeroLine =
    counted.length === 0
      ? firstMeasurable
        ? ` The first 24 hour point this list can measure is ${iso(firstMeasurable)}; until that moment passes, a zero here means nothing has come due yet, not that the measurement failed.`
        : ` No room in this list carries an archived baseline price, so no room in it can be measured yet; a zero here means that, not that the measurement failed.`
      : "";
  // How many rooms in this list are split, not how many measured ones were excluded: "0 split
  // and excluded" read as "no split rooms here" while the list holds 14 of them.
  const splitTotal = records.filter((r) => r.split).length;
  const splitLine = `${splitTotal} split room(s) in this list, shown and left out of the tally${splitShown ? ` (${splitShown} of them measured)` : " (none measured yet)"}`;
  const line =
    counted.length === 0
      ? `${basis} No room has a measurement inside the ${OUTCOME_TOLERANCE_MIN} minute window yet, so there is no tally to give. Of the ${records.length}: ${pending} still waiting for their 24 hour point, ${unmeasured} with no archived baseline price to compare against (the reason is printed on each room), ${outside} measured outside the window, ${splitLine}.`
      : `${counted.length} room(s) measured inside the ${OUTCOME_TOLERANCE_MIN} minute window: ${right} right, ${wrong} wrong, out of the ${records.length} closed room(s) in this list, ${neverMeasurable} of which carry no archived baseline price and can never be measured. ${basis} Closes run from ${range}. Of the ${records.length}: ${pending} still waiting, ${unmeasured} with no archived baseline price, ${outside} measured outside the window, ${splitLine}.`;

  return `<div class="note"><strong>Tally.</strong> ${line}${unpublishedLine}${zeroLine}${
    generatedAt ? ` Measured by the build at ${iso(generatedAt)}.` : ""
  }</div>
<div class="note"><strong>How this is measured.</strong> The horizon is exactly 24 hours after the close time the record carries. The price is read once, at or after that moment, from the same CoinGecko endpoint the score uses (<span class="mono">coins/markets</span>, the same coin id), and the fetch time and the URL are stored beside it so anyone can re-check it. The comparison is against the price in the evidence payload the room was opened with, printed with its own fetch time: that is a payload fetch time, not a price sampled at the open second, and the gap is printed with it. RUG is right if the 24 hour price is lower, REAL is right if it is the same or higher; a split room has no winner, is shown as SPLIT and is left out. A measurement inside ${OUTCOME_TOLERANCE_MIN} minutes of the point counts; a later one is shown with its real offset and left out of the tally. Nothing is inferred and no price is ever reconstructed from a source that only answers for now. This is a fact about the token, not a score of the player, and no player is ranked with it.</div>`;
}
