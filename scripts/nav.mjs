// One navigation for the whole site.
//
// Every page carries the same list, in the same order, as real anchors with real hrefs, and the
// page's own destination is marked aria-current. It lives here once so a route cannot drift from
// the others: this runs in the build before prerender, so a page added to the tree gets the same
// nav the next time the build runs, and a page that loses it gets it back.
//
// Anchors, not buttons: a judge can open a destination in a new tab, see where a link goes before
// clicking, and the site still navigates if a script fails. The shell routes that switch views in
// place keep working because app.js intercepts the five ids it already knew (nav-room, nav-record,
// nav-ledger, nav-reader, nav-how); the four new destinations are ordinary page loads.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname, sep } from "node:path";

const ITEMS = [
  ["/room/", "Room", "nav-room"],
  ["/record/", "Check a record", "nav-record"],
  ["/ledger/", "Ledger", "nav-ledger"],
  ["/reader/", "Score guide", "nav-reader"],
  ["/how/", "How to play", "nav-how"],
  ["/replay/", "Replay", "nav-replay"],
  ["/proof/", "Evidence", "nav-proof"],
  ["/collection/", "Cards", "nav-collection"],
  ["/pin/", "Build pin", "nav-pin"],
];

const BRAND =
  '<a class="brand" href="/"><svg class="seal" viewBox="0 0 120 120" aria-hidden="true">' +
  '<circle cx="60" cy="60" r="58" fill="#F2EDE3"/>' +
  '<circle cx="60" cy="60" r="50" fill="none" stroke="#101418" stroke-width="4"/>' +
  '<path d="M60 34 L76 60 L60 86 L44 60 Z" fill="#101418"/>' +
  '<path d="M20 80 L100 40" stroke="#101418" stroke-width="9"/></svg>' +
  '<span class="wordmark">Trutinar<small>truth \u00b7 tribunal</small></span></a>';

// The wallet chip is part of the header on every page, in the same place: home used to be the only
// page carrying it, and the inner pages put it somewhere else, so the same width produced two
// different headers. app.js paints its text wherever the id exists.
const WSTAT =
  '<span class="wstat" id="wstat" title="status of the wallet this page will use">no wallet connected</span>';

// The route a file serves. A page that is not one of the nine destinations still gets the nav,
// with nothing marked current; /check/ marks "Check a record" because that is the page it is.
function routeFor(file) {
  const rel = relative(process.cwd(), file).split(sep).join("/");
  // The home page is the room view: app.js routes "/" to the room, so Room is the current item
  // there too. /verdict/<mint>/index.html is a JSON document served at an address, not a page,
  // and it is skipped below before this is asked.
  if (rel === "index.html") return "/room/";
  if (rel.startsWith("check/")) return "/record/";
  const m = rel.match(/^([^/]+)\/index\.html$/);
  return m ? `/${m[1]}/` : null;
}

// The nine items are emitted in two groups: the four the site is about, then the five that read
// the record. On a phone the second group gets its own row instead of running off the edge of a
// scrolling strip, so every destination is on the screen rather than five of them hidden.
const GROUP_AT = 4;

function navFor(current) {
  const link = ([href, label, id]) => {
    const cur = href === current ? "true" : "false";
    return `<a href="${href}" id="${id}" aria-current="${cur}">${label}</a>`;
  };
  const g1 = ITEMS.slice(0, GROUP_AT).map(link).join("");
  const g2 = ITEMS.slice(GROUP_AT).map(link).join("");
  return `<nav><span class="navgrp">${g1}</span><span class="navgrp navgrp-2">${g2}</span></nav>`;
}

function htmlFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) htmlFiles(p, out);
    else if (name.endsWith(".html")) out.push(p);
  }
  return out;
}

let rewritten = 0;
for (const file of htmlFiles(process.cwd())) {
  const src = readFileSync(file, "utf8");
  // /verdict/<mint>/index.html is a JSON document with an .html name: it is data served at an
  // address, not a page, so it gets no navigation.
  if (!/<html[\s>]/i.test(src)) continue;
  const nav = navFor(routeFor(file));
  const header = `<header class="bar">${BRAND}${WSTAT}${nav}</header>`;
  let next;
  if (/<header class="bar">[\s\S]*?<\/header>/.test(src)) {
    // The whole header is rewritten, not just the nav: brand, chip and nav in one order on every
    // page is the point, and a page that carried an extra element would drift otherwise.
    next = src.replace(/<header class="bar">[\s\S]*?<\/header>/, header);
  } else if (/<nav\b[\s\S]*?<\/nav>/.test(src)) {
    next = src.replace(/<nav\b[\s\S]*?<\/nav>/, header);
  } else {
    // A page that never had a header gets one, so no page is a dead end: /pin/, /er/ and
    // /replay/ were reachable only by typing the address.
    const m = src.match(/<div class="(pin-wrap|er-wrap|rp)">/);
    if (!m) {
      console.error(`nav: ${relative(process.cwd(), file)} has no <nav> and no header slot`);
      process.exitCode = 1;
      continue;
    }
    const at = src.indexOf(m[0]) + m[0].length;
    next = src.slice(0, at) + header + src.slice(at);
  }
  if (next !== src) {
    writeFileSync(file, next);
    rewritten++;
  }
}
console.log(`nav: ${ITEMS.length} destinations on every page, ${rewritten} file(s) rewritten`);
