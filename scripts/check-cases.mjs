#!/usr/bin/env node
// Fails the build when the frozen case list names a mint this build has no payload for.
//
// data/cases.json picks the round's case from the hour number, in a fixed order, so a rebuild can
// never change which case an hour opens. That only works if every mint in the list is one the
// build can serve a card for; a mint without a payload would open a round with no evidence, so the
// build stops here instead.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, "data/cases.json"), "utf8"));
const tokens = JSON.parse(fs.readFileSync(path.join(ROOT, "data/tokens.json"), "utf8"));

const have = new Set(tokens.map((t) => t.mint));
const missing = (cases.mints || []).filter((m) => !have.has(m));
if (!Array.isArray(cases.mints) || cases.mints.length === 0) {
  console.error("check-cases: data/cases.json lists no mints, so no hour could open a case");
  process.exit(1);
}
if (missing.length) {
  console.error(`check-cases: ${missing.length} mint(s) in data/cases.json have no payload in data/tokens.json: ${missing.join(", ")}`);
  process.exit(1);
}
const dup = cases.mints.filter((m, i) => cases.mints.indexOf(m) !== i);
if (dup.length) {
  console.error(`check-cases: data/cases.json repeats ${dup.join(", ")}, which would skew the hour-to-case mapping`);
  process.exit(1);
}
console.log(`check-cases: ${cases.mints.length} case mint(s), each with a payload in this build`);
