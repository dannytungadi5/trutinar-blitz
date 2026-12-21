// Hash-addressed archive of the evidence payload.
//
// data/tokens.json is replaced on every refresh. A room stores the hash of the payload it was
// opened with, so the moment that file is replaced an older room has nothing left to compare
// against, and the one check a reader can do by hand stops working. This writes every payload
// version to data/payloads/<evidence_hash>.json and keeps an index beside it, so any hash a
// room ever stored stays readable at a fixed address.
//
// Files are written once and never overwritten: a hash names its own content, so an existing
// file with that name is the same snapshot by construction.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIR = path.join(ROOT, "data", "payloads");
const INDEX = path.join(DIR, "index.json");

export function archiveTokens(tokens, { when = new Date().toISOString() } = {}) {
  fs.mkdirSync(DIR, { recursive: true });
  let index = [];
  if (fs.existsSync(INDEX)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(INDEX, "utf8"));
      if (Array.isArray(parsed)) index = parsed;
    } catch (e) {
      index = [];
    }
  }
  const byHash = new Map(index.filter((r) => r && r.evidence_hash).map((r) => [r.evidence_hash, r]));
  const written = [];
  const kept = [];
  for (const t of tokens || []) {
    if (!t || !t.evidence_hash) continue;
    const file = path.join(DIR, `${t.evidence_hash}.json`);
    if (fs.existsSync(file)) kept.push(t.evidence_hash);
    else {
      fs.writeFileSync(file, JSON.stringify(t, null, 2) + "\n");
      written.push(t.evidence_hash);
    }
    if (!byHash.has(t.evidence_hash)) {
      byHash.set(t.evidence_hash, {
        evidence_hash: t.evidence_hash,
        mint: t.mint,
        symbol: t.symbol || null,
        fetched_at: t.fetched_at,
        fragility: t.fragility,
        rule_set_version: t.rule_set_version,
        fee_table_version: t.fee_table_version,
        file: `data/payloads/${t.evidence_hash}.json`,
        archived_at: when,
      });
    }
  }
  const out = [...byHash.values()].sort((a, b) => String(a.fetched_at).localeCompare(String(b.fetched_at)));
  fs.writeFileSync(INDEX, JSON.stringify(out, null, 2) + "\n");
  return { written, kept, total: out.length };
}

// Run directly: archive whatever data/tokens.json currently holds, so the payload that is live
// right now gets its own snapshot before any refresh replaces it.
if (import.meta.url === `file://${process.argv[1]}`) {
  const DEST = path.join(ROOT, "data", "tokens.json");
  if (!fs.existsSync(DEST)) {
    console.error("no data/tokens.json to archive");
    process.exit(1);
  }
  const res = archiveTokens(JSON.parse(fs.readFileSync(DEST, "utf8")));
  console.log(`archived ${res.written.length} new snapshot(s), ${res.kept.length} already held, ${res.total} in the index`);
  for (const h of res.written) console.log("  + data/payloads/" + h + ".json");
}

// Hash preimages. data/inputs/<hash>.json holds the exact bytes the evidence hash was taken
// over, so `sha256sum data/inputs/<hash>.json` reproduces the hash a room stored. Written once,
// never overwritten, and only if the bytes hash to the name they are filed under.
const INPUT_SRC = "/tmp/fragility-inputs";
const INPUT_DIR = path.join(ROOT, "data", "inputs");

export function archiveInputs(tokens) {
  fs.mkdirSync(INPUT_DIR, { recursive: true });
  const written = [];
  const missing = [];
  const mismatched = [];
  for (const t of tokens || []) {
    const h = t && t.evidence_hash;
    if (!h) continue;
    // Stored gzipped because the bodies are megabytes each and a refresh happens every two
    // hours. The hash is over the uncompressed bytes, so the check a stranger runs is
    // `gunzip -c <hash>.json.gz | sha256sum`.
    const dest = path.join(INPUT_DIR, `${h}.json.gz`);
    if (fs.existsSync(dest)) continue;
    const src = path.join(INPUT_SRC, `${h}.json`);
    if (!fs.existsSync(src)) { missing.push(h); continue; }
    const bytes = fs.readFileSync(src);
    if (createHash("sha256").update(bytes).digest("hex") !== h) { mismatched.push(h); continue; }
    const gz = gzipSync(bytes, { level: 9 });
    if (createHash("sha256").update(gunzipSync(gz)).digest("hex") !== h) { mismatched.push(h); continue; }
    fs.writeFileSync(dest, gz);
    written.push(h);
  }
  return { written, missing, mismatched };
}
