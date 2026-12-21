// The pin, in a form a reviewer can check from outside.
//
// A fingerprint printed only on our machine is not a pin. This writes the manifest into the build
// itself (data/pin-manifest.txt) and its hash into data/pin.json, so anyone can fetch both, run
// sha256sum on the manifest, and compare. The manifest cannot list the two files that carry it,
// or it would contain its own hash; both are named in "excludes" so the omission is visible.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isPublished } from "../publish.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
// _headers and _worker.js are read by the host as configuration and are never served at their
// own paths, so a manifest line for them could not be checked by fetching it. They are named in
// "excludes" so the omission stays visible.
const SKIP = new Set(["data/pin-manifest.txt", "data/pin.json", "pin/index.html", "_headers", "_worker.js"]);
// Build output is not part of the tree that ships: target/ is the Rust build (280 MB of
// intermediates), and a walk over it made this script look hung, which is how data/pin.json came to
// sit stale against the files it is supposed to pin.
const SKIP_DIRS = new Set(["node_modules", ".git", "target", "dist", "build"]);
// Dot-directories are tool state, never part of the tree that ships.
const isDotDir = (name) => name.startsWith(".");

const files = [];
(function walk(dir) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = path.relative(root, full).split(path.sep).join("/");
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(name) || isDotDir(name)) continue;
      walk(full);
    } else if (!SKIP.has(rel) && !rel.endsWith(".log")) {
      files.push(rel);
    }
  }
})(root);

// The manifest lists exactly what the host publishes, from the same list the worker refuses
// everything else by. A line a reader cannot open is a claim a reader can disprove, so the
// unpublished part of this tree (build scripts, the test harness, the program source, the
// worker's server modules) is not listed here; the repository pins that code.
const served = files.filter(isPublished);
const skippedUnserved = files.length - served.length;

const lines = served.map((rel) => `${createHash("sha256").update(fs.readFileSync(path.join(root, rel))).digest("hex")}  ./${rel}`);
const manifest = lines.join("\n") + "\n";
fs.writeFileSync(path.join(root, "data/pin-manifest.txt"), manifest);
const fingerprint = createHash("sha256").update(manifest).digest("hex");
fs.writeFileSync(
  path.join(root, "data/pin.json"),
  JSON.stringify(
    {
      fingerprint,
      algorithm: "sha256 of the file data/pin-manifest.txt, which lists one sha256 per file",
      files: served.length,
      unserved_paths_not_listed: skippedUnserved,
      generated_at: new Date().toISOString(),
      manifest: "/data/pin-manifest.txt",
      excludes: [...SKIP],
      note: "The manifest lists exactly the paths the host publishes, taken from the same list the worker uses to refuse everything else, so every line resolves on the host. The five excluded paths are the manifest, this document, the page that prints them, and the two files the host reads as configuration instead of serving (_headers and _worker.js). The parts of the repository that are not published (build scripts, the test harness, the program source, the worker's server modules) are not listed here; the repository pins those.",
    },
    null,
    2
  ) + "\n"
);
console.log(`pin: ${served.length} served files (${skippedUnserved} unserved paths not listed), fingerprint ${fingerprint}`);
