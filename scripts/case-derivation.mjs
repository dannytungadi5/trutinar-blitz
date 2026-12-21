// Prints the case for each hour, from the hour alone, so the derivation can be checked
// without a browser: node scripts/case-derivation.mjs [hours-back] [hours-forward]
import fs from "node:fs";
import path from "node:path";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, "data/cases.json"), "utf8"));
const tokens = JSON.parse(fs.readFileSync(path.join(ROOT, "data/tokens.json"), "utf8"));
const byMint = new Map(tokens.map((t) => [t.mint, t]));
const back = Number(process.argv[2] || 0);
const fwd = Number(process.argv[3] || 4);
const hourNow = Math.floor(Date.now() / 3600000);
const fmt = (b) => new Date(b * 3600000).toISOString().slice(0, 13) + "Z";
for (let h = -back; h <= fwd; h++) {
  const bucket = hourNow + h;
  const idx = ((bucket % cases.mints.length) + cases.mints.length) % cases.mints.length;
  const mint = cases.mints[idx];
  const t = byMint.get(mint);
  console.log(`hour ${bucket} ${fmt(bucket)}  bucket % ${cases.mints.length} = ${idx}  ->  ${t ? t.symbol : "(no payload)"}  ${mint}`);
}
console.log(`\nfrozen list, in order: ${cases.mints.map((m) => (byMint.get(m) || {}).symbol || m.slice(0, 6)).join(", ")}`);
