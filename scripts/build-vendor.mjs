#!/usr/bin/env node
// Builds vendor/web3.js: the one library the browser runs, bundled from node_modules and served
// from this origin, so no page imports anything from a remote host.
//
// The bundle is checked in because the site has to work from a static host with no build step at
// serve time. This script is how it is made, and the version it bundles is the version pinned in
// package.json. Run it after changing that pin, then commit the file it writes.
//
// Usage: npm run build:vendor
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "vendor/web3.js");
const PKG = "@solana/web3.js";

let version;
try {
  version = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", PKG, "package.json"), "utf8")).version;
} catch {
  console.error(`build-vendor: ${PKG} is not installed in this tree. Run npm install first.`);
  process.exit(1);
}

let esbuild;
try {
  esbuild = createRequire(import.meta.url)("esbuild");
} catch {
  console.error("build-vendor: esbuild is not installed. Run npm install first.");
  process.exit(1);
}

const result = await esbuild.build({
  stdin: {
    contents: `export * from "${PKG}";`,
    resolveDir: ROOT,
    loader: "js",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2020",
  minify: false,
  write: false,
  banner: {
    js: `/* ${PKG} ${version} \u00b7 bundled with esbuild ${esbuild.version} from node_modules, served from this origin. No remote import in this file. Rebuild: npm run build:vendor */`,
  },
});

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, result.outputFiles[0].text);
console.log(`build-vendor: wrote vendor/web3.js from ${PKG} ${version} (${result.outputFiles[0].text.length} bytes)`);
