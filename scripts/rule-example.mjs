// A worked example of the two outcome rules the tally depends on, on a real room, so a reader can
// see the rules fire and re-check them.
//
// This is NOT a published outcome. It prefers a room whose 24 hour point has not arrived, reads the
// baseline price out of the archived payload that room committed to, reads the price NOW from the
// same CoinGecko endpoint the score uses, and shows what each rule would say about that price.
// If every unmeasured room's point has already passed, it uses one of those and says the point has
// passed instead of promising a collection run that may not happen. The published measurement
// stays null until outcomes.mjs writes one: this script never writes into outcomes.json.
import fs from "node:fs";
import path from "node:path";
import { priceNow } from "./cgprice.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const abs = (p) => path.join(ROOT, p);
const readJson = (p) => JSON.parse(fs.readFileSync(abs(p), "utf8"));

const outcomes = readJson("data/outcomes.json");
const records = Array.isArray(outcomes.records) ? outcomes.records : [];
// The earliest closed room with an archived baseline and no measurement. A room whose point is
// still ahead is preferred, so the example cannot be mistaken for a measurement; a room whose point
// has passed is used only when no such room is left, and the note below says so.
const candidates = records
  .filter((r) => !r.measurement && r.baseline && typeof r.baseline.price_usd === "number" && r.baseline.coingecko_id)
  .sort((a, b) => new Date(a.due_at) - new Date(b.due_at));
const now = Date.now();
const pick = candidates.find((r) => new Date(r.due_at).getTime() > now) || candidates[0];
if (!pick) {
  console.log("rule example: no closed room with an archived baseline and an unmeasured point, nothing written");
  process.exit(0);
}

const later = await priceNow(pick.baseline.coingecko_id);
const lower = later.price_usd < pick.baseline.price_usd;
const minutesToPoint = Math.round((new Date(pick.due_at).getTime() - Date.now()) / 60000);

const out = {
  generated_at: new Date().toISOString(),
  kind: "worked example of the outcome rules, not a published outcome",
  why_not_an_outcome: `room ${pick.room_id} closes its 24 hour window at ${pick.due_at}, which is ${
    minutesToPoint > 0
      ? `${minutesToPoint} minute(s) away`
      : `${-minutesToPoint} minute(s) past, and this build holds no measurement for it inside the window`
  }. Nothing in this file is a measurement and it is never copied into outcomes.json.`,
  room: {
    key: pick.key,
    mint: pick.mint,
    room_id: pick.room_id,
    verdict: pick.verdict,
    votes: pick.votes,
    split: pick.split,
    closed_at: pick.closed_at,
    due_at: pick.due_at,
  },
  baseline: {
    price_usd: pick.baseline.price_usd,
    price_as_of: pick.baseline.price_as_of,
    coingecko_id: pick.baseline.coingecko_id,
    evidence_hash: pick.baseline.evidence_hash,
    where_it_comes_from: `data/payloads/${pick.baseline.evidence_hash}.json, the payload this room committed to as its evidence hash`,
  },
  later_price: {
    price_usd: later.price_usd,
    fetched_at: later.fetched_at,
    source_url: later.source_url,
    same_endpoint_as_the_score: true,
  },
  rules: {
    rug_is_right_when: "the later price is lower than the baseline price",
    real_is_right_when: "the later price is the same as or higher than the baseline price",
    this_price_is_lower: lower,
    rule_marks_correct: lower ? "RUG" : "REAL",
    rule_marks_wrong: lower ? "REAL" : "RUG",
    arithmetic: `${later.price_usd} ${lower ? "<" : ">="} ${pick.baseline.price_usd}`,
  },
  how_to_check: {
    request: `curl -s '${later.source_url}' -H 'x-cg-pro-api-key: <your CoinGecko key>'`,
    public_host_alternative: later.source_url.replace("pro-api.coingecko.com/api/v3", "api.coingecko.com/api/v3"),
    field: "current_price in the first element of the JSON array",
    recompute: "if current_price is below baseline.price_usd, the rule marks RUG right and REAL wrong; otherwise REAL right and RUG wrong",
  },
};

fs.writeFileSync(abs("data/rule-example.json"), JSON.stringify(out, null, 1));
console.log(
  `rule example: room ${pick.room_id} baseline ${pick.baseline.price_usd} vs now ${later.price_usd} (${out.rules.arithmetic}) -> rule marks ${out.rules.rule_marks_correct} right`
);
