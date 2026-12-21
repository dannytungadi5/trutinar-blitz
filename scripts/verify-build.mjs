// Reads back what prerender wrote and refuses the build if any page disagrees with the payload
// this build serves. This is the check that makes "one number per page" a property of the
// build instead of a hope: a stale card, a missing archive or a page left with a placeholder
// fails here, before anything is deployed.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const abs = (p) => path.join(ROOT, p);
const tokens = JSON.parse(fs.readFileSync(abs("data/tokens.json"), "utf8"));
const problems = [];

// The decoder is generated from docs/account-fields.json, and this is what makes the field list
// the layout: if the two disagree, the build stops here rather than serving a page that prints
// the wrong byte for a field.
{
  const spec = JSON.parse(fs.readFileSync(abs("docs/account-fields.json"), "utf8"));
  const room = fs.readFileSync(abs("decoders.generated.js"), "utf8");
  if (!room.includes(`export const ROOM_SIZE = ${spec.room.size};`)) problems.push("decoders.generated.js room size does not match docs/account-fields.json");
  if (!room.includes(`export const ROOM_FIELDS = ${JSON.stringify(spec.room.fields)};`)) problems.push("decoders.generated.js room field list does not match docs/account-fields.json");
  if (!room.includes(`export const VERDICT_FIELDS = ${JSON.stringify(spec.verdict.fields)};`)) problems.push("decoders.generated.js verdict field list does not match docs/account-fields.json");
}

for (const t of tokens) {
  const label = t.symbol || t.mint.slice(0, 6);
  const page = fs.readFileSync(abs(`check/${t.mint}/index.html`), "utf8");
  const json = JSON.parse(fs.readFileSync(abs(`verdict/${t.mint}/index.html`), "utf8"));

  if (!page.includes(t.evidence_hash)) problems.push(`${label}: check page does not carry the served evidence hash ${t.evidence_hash.slice(0, 12)}`);
  if (!page.includes(t.fetched_at)) problems.push(`${label}: check page does not carry the served fetch time ${t.fetched_at}`);
  const score = t.fragility === null ? "n/a" : t.fragility.toFixed(1);
  if (!page.includes(`>${score}</span>`)) problems.push(`${label}: check page does not show the served score ${score}`);
  if (!fs.existsSync(abs(`data/payloads/${t.evidence_hash}.json`))) problems.push(`${label}: served payload ${t.evidence_hash.slice(0, 12)} has no archived snapshot`);
  // The one check a stranger can do by hand: sha256 of this file is the hash in the record.
  // The file as served, decompressed exactly the way a stranger does it, has to hash to the
  // name it is filed under. Hashing the bytes on disk would not prove that.
  const inputFile = abs(`data/inputs/${t.evidence_hash}.json.gz`);
  if (!fs.existsSync(inputFile)) problems.push(`${label}: served hash ${t.evidence_hash.slice(0, 12)} has no published preimage in data/inputs/`);
  else {
    let got = null;
    try { got = createHash("sha256").update(gunzipSync(fs.readFileSync(inputFile))).digest("hex"); }
    catch (e) { problems.push(`${label}: data/inputs/${t.evidence_hash.slice(0, 12)}.json.gz does not gunzip (${e.message})`); }
    if (got && got !== t.evidence_hash) problems.push(`${label}: gunzip of data/inputs/${t.evidence_hash.slice(0, 12)}.json.gz hashes to ${got.slice(0, 12)}, not to its own name`);
  }
  if (json.mint !== t.mint) problems.push(`${label}: verdict endpoint is about ${json.mint}`);
  if (!json.generated_at) problems.push(`${label}: verdict endpoint has no generated_at`);
  if (page.includes("{{")) problems.push(`${label}: check page still holds a placeholder`);
  if (/Two snapshots on this page/.test(page)) problems.push(`${label}: check page still carries the two-snapshot notice`);
}

// The card template lives in one file; if the page and the module disagree, the next redraw
// would change what a reader sees between the HTML and the live card.
const card = fs.readFileSync(abs("card.js"), "utf8");
if (!card.includes("export function payloadCardHTML")) problems.push("card.js no longer exports payloadCardHTML, so the build card and the live card are two renderers again");

// No inline scripts. The site's Content-Security-Policy is script-src 'self', so an inline
// block never runs: a page that carries one looks fine and does nothing. That happened once
// (the /er page sat on "reading…" for ever), so the build refuses it now.
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = path.join(dir, e.name);
  if (e.isDirectory()) return e.name === "node_modules" || e.name.startsWith(".") ? [] : walk(full);
  return e.name.endsWith(".html") ? [full] : [];
});
for (const file of walk(ROOT)) {
  const html = fs.readFileSync(file, "utf8");
  for (const m of html.matchAll(/<script\b[^>]*>/g)) {
    if (!/\bsrc=/.test(m[0])) problems.push(`${path.relative(ROOT, file)}: inline <script> cannot run under script-src 'self'`);
  }
}

// The public round's case must be a pure function of the hour over a frozen list. If a mint
// in that list has no payload here, an hour would have no case, so the build stops and a
// person decides instead of the derivation quietly changing shape.
const cases = JSON.parse(fs.readFileSync(abs("data/cases.json"), "utf8"));
const byMint = new Map(tokens.map((t) => [t.mint, t]));
if (!Array.isArray(cases.mints) || !cases.mints.length) problems.push("data/cases.json: no mints");
for (const mint of cases.mints || []) {
  if (!byMint.has(mint)) problems.push(`data/cases.json: ${mint.slice(0, 8)} is in the frozen case list but has no payload in data/tokens.json`);
}
const hourNow = Math.floor(Date.now() / 3600000);
const table = [];
for (let h = 0; h < 4; h++) {
  const bucket = hourNow + h;
  const mint = cases.mints[bucket % cases.mints.length];
  const t = byMint.get(mint);
  table.push(`hour ${bucket} (${bucket} mod ${cases.mints.length} = ${bucket % cases.mints.length}) -> ${t ? t.symbol : mint.slice(0, 8)}`);
}
console.log("case derivation:\n  " + table.join("\n  "));

// The automated clerk can only be named by the address list in app.js: the program stores no bot
// flag, so a clerk seat reads back as an ordinary seat with simulated = 0. If that list goes empty
// while the pages still speak of an automated seat, the honest label silently becomes a false one.
// A build that cannot tell a clerk seat from a person must not ship.
{
  const fsx = await import("node:fs");
  const src = fsx.readFileSync("app.js", "utf8");
  const m = src.match(/const AUTOMATED = \[([\s\S]*?)\]/);
  const keys = m ? [...m[1].matchAll(/"([1-9A-HJ-NP-Za-km-z]{32,44})"/g)].map((x) => x[1]) : [];
  if (!keys.length) problems.push("app.js: AUTOMATED is empty or missing, but the pages name an automated seat");
  const mentions = (src.match(/automated clerk/g) || []).length;
  if (mentions < 3) problems.push(`app.js: the automated clerk is disclosed in ${mentions} place(s), expected at least 3 (seat chip, composition line, voting rule)`);
  for (const f of ["index.html", "room/index.html"]) {
    if (fsx.existsSync(f) && /0 simulated/.test(fsx.readFileSync(f, "utf8"))) problems.push(`${f}: carries a bare "0 simulated" claim`);
  }
}

// Two things must never reach a served file: a person's name, and a path from the machine this was
// built on. The name list is read only from the environment (TRUTINAR_NICKNAMES), so this checker
// carries neither the name it forbids nor a machine path of its own. No list means the name scan is
// skipped with one clear line, because a person who clones the repo cannot be expected to have one;
// a name that IS found still stops the build. The path scan has no such excuse and always runs.
{
  const fsx = await import("node:fs");
  const names = (process.env.TRUTINAR_NICKNAMES || "").split(/[,\s]+/).filter(Boolean);
  // Dot-directories are tool state and are never part of the tree that ships.
  const skip = /^(data\/inputs|vendor|fonts|img|node_modules|\.)/;
  const walk = (dir, out = []) => {
    for (const e of fsx.readdirSync(dir, { withFileTypes: true })) {
      const rel = (dir + "/" + e.name).replace(/^\.\//, "");
      if (skip.test(rel)) continue;
      if (e.isDirectory()) walk(rel, out);
      else if (/\.(js|mjs|css|html|json|txt|md|svg|webmanifest|xml|sh|toml)$/i.test(e.name)) out.push(rel);
    }
    return out;
  };
  const files = walk(".");
  const nameHits = [];
  const pathHits = [];
  for (const f of files) {
    let text = "";
    try { if (fsx.statSync(f).size > 3_000_000) continue; text = fsx.readFileSync(f, "utf8"); } catch (_) { continue; }
    const low = text.toLowerCase();
    for (const n of names) {
      if (new RegExp(`(^|[^a-z0-9])${n.toLowerCase()}([^a-z0-9]|$)`).test(low)) { nameHits.push(`${f}: ${n}`); break; }
    }
    // This checker names the patterns it forbids, so it is the one file exempt from the path scan.
    if (f !== "scripts/verify-build.mjs") {
      if (/\/home\/|\/Users\/|\/root\//.test(text)) pathHits.push(`${f}: absolute home path`);
      else if (/\bsandbox\b/.test(low)) pathHits.push(`${f}: machine account name`);
    }
  }
  if (pathHits.length) problems.push(`machine path scan: a build machine path appears in served files: ${pathHits.slice(0, 8).join(", ")}${pathHits.length > 8 ? ` (+${pathHits.length - 8} more)` : ""}`);
  // An operator build is one that carries this machine's own settings. On such a build the list is
  // mandatory: skipping it here is how a person's name reached a served file three times today. A
  // fresh clone sets none of these, so it still builds without a list, as promised in the README.
  const operatorBuild = Boolean(process.env.TRUTINAR_ENV || process.env.TRUTINAR_RUNDIR);
  if (!names.length && operatorBuild) {
    problems.push("name scan: this is an operator build (TRUTINAR_ENV or TRUTINAR_RUNDIR is set) but TRUTINAR_NICKNAMES is empty, so the scan could not run");
  } else if (!names.length) {
    console.log("verify-build: name scan skipped (no TRUTINAR_NICKNAMES in the environment)");
  } else if (nameHits.length) {
    problems.push(`name scan: a person's name appears in served files: ${nameHits.slice(0, 8).join(", ")}${nameHits.length > 8 ? ` (+${nameHits.length - 8} more)` : ""}`);
  }
}

if (problems.length) {
  console.error("verify-build: FAILED, nothing should be deployed");
  for (const p of problems) console.error("  - " + p);
  process.exit(1);
}
console.log(`verify-build: ${tokens.length} page(s) agree with the payload this build serves`);
