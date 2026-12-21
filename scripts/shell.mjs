// One source of truth for the shell's views.
//
// Every page that loads app.js carries the same ten <main id="view-..."> blocks, because the
// router switches between them without a page load. They had drifted: index.html carried the
// home hero inside #view-room and the other six app-shell pages did not, so a judge who moved
// from /how/ to Room landed on a round screen with no hero and no practice control.
//
// The source of a view is the page that renders it, not index.html. index.html is not the newest
// copy of every view: /check/'s token view and /record/'s byte sentence are newer there than the
// hidden copies in the other shells, and copying index.html over them would have reverted that
// wording on the page that shows it. So each view is taken from its owner, which is the page whose
// own destination it is, and a page keeps its own copy of the view it renders. The result is that
// every page renders exactly what it rendered before, and the only thing that changes is the
// hidden copies plus the views a page was missing.
//
// What this deliberately does not touch: each page's <head> (title, description, OG), its <body>
// attributes, which view is visible on that page (the class on its own <main>), and anything
// outside the view blocks. Those are per-page facts, not shell facts.
//
// index.html is a consumer too, not only an owner. It is the page a judge starts from, and a
// client-side route from / to Check a record, the ledger, the reader or How it works shows the copy
// that lives inside index.html. Those four copies had drifted: a flat "228 bytes" for the verdict
// account, a two-row ledger list from the previous day, an older reader line and an older example
// card note. So index.html now takes the views it does not own from their owners like every other
// shell does. It stays the owner of room, roompage, playerpage and verdict, and it keeps its own
// copies of two views on purpose: `rooms` is the empty container the docket list renders into (the
// owners carry a prerendered list from build time) and `tokencheck` carries wording /check/ does not
// have (the devnet line and the note that the score can move between visits), so syncing it would
// revert that. Both are held for the owner to decide, not silently synced.
import { readFileSync, writeFileSync } from "node:fs";

// The page that renders each view. A view not listed here is owned by index.html.
const OWNER = {
  rooms: "room/index.html", // the docket list
  record: "record/index.html", // check a record
  tokencheck: "check/index.html", // token check
  ledger: "ledger/index.html",
  reader: "reader/index.html",
  how: "how/index.html",
};

// Every view is taken from its owner, including `record`, which two pages render: /record/ and the
// /check/ alias. They disagreed about one field (228 bytes against "228 or 212 bytes, depending on
// when it was written"), and two of the public rooms carry a 212-byte verdict account, so the
// narrower sentence was wrong on those rooms. /record/'s version is the one both pages now carry.
const KEEP_OWN = new Set();

// Views a page keeps even though another page owns them, with the reason above. Only index.html has
// any, and it has them because the owner's copy would be a regression there, not a fix.
const KEEP_OWN_BY_PAGE = {
  "index.html": new Set(["rooms", "tokencheck"]),
};

const PAGES = [
  "index.html",
  "how/index.html",
  "room/index.html",
  "check/index.html",
  "record/index.html",
  "ledger/index.html",
  "reader/index.html",
];

const RE = /<main id="view-([a-z0-9-]+)"([^>]*)>([\s\S]*?)<\/main>/g;

function blocks(html) {
  const out = [];
  let m;
  RE.lastIndex = 0;
  while ((m = RE.exec(html))) out.push({ name: m[1], attrs: m[2], body: m[3], start: m.index, end: m.index + m[0].length });
  return out;
}

const sources = new Map();
const order = [];
const baseBlocks = blocks(readFileSync("index.html", "utf8"));
if (!baseBlocks.length) throw new Error("shell: index.html carries no view blocks");
for (const b of baseBlocks) {
  const owner = OWNER[b.name] || "index.html";
  const html = owner === "index.html" ? null : readFileSync(owner, "utf8");
  const found = html ? blocks(html).find((x) => x.name === b.name) : b;
  if (!found) throw new Error(`shell: owner ${owner} does not carry view-${b.name}`);
  sources.set(b.name, found.body);
  order.push(b.name);
}

let touched = 0;
let filled = 0;
for (const file of PAGES) {
  const html = readFileSync(file, "utf8");
  const own = blocks(html);
  if (!own.length) throw new Error(`shell: ${file} carries no view blocks`);
  const ownByName = new Map(own.map((b) => [b.name, b]));
  const keepOwn = KEEP_OWN_BY_PAGE[file] || KEEP_OWN;
  let out = "";
  let cursor = 0;
  for (const b of own) {
    const body = keepOwn.has(b.name) ? b.body : sources.get(b.name);
    if (body === undefined) throw new Error(`shell: ${file} has view-${b.name}, no page owns it`);
    out += html.slice(cursor, b.start);
    out += `<main id="view-${b.name}"${b.attrs}>${body}</main>`;
    cursor = b.end;
  }
  // A view this page was missing: insert it in index.html's order, hidden, because it is not this
  // page's destination.
  for (const name of order) {
    if (ownByName.has(name)) continue;
    const body = sources.get(name);
    const at = order.indexOf(name);
    const nextName = order.slice(at + 1).find((n) => ownByName.has(n));
    const block = `<main id="view-${name}" class="hidden">${body}</main>`;
    if (nextName) {
      const pos = out.indexOf(`<main id="view-${nextName}"`);
      if (pos < 0) throw new Error(`shell: could not place view-${name} in ${file}`);
      out = out.slice(0, pos) + block + "\n  " + out.slice(pos);
    } else {
      out += "\n  " + block;
    }
    ownByName.set(name, { name, attrs: ' class="hidden"', body });
    filled++;
  }
  out += html.slice(cursor);
  if (out !== html) {
    writeFileSync(file, out);
    touched++;
  }
}
console.log(`shell: ${order.length} views from their owners into ${touched} of ${PAGES.length} page(s), ${filled} missing view(s) filled`);
