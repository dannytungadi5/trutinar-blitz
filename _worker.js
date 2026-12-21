// Front-end routing only: the two addresses that carry an id in the path are rendered by
// the app itself, which reads the account from devnet in the browser. Every other path is
// the plain static file it looks like, including the prerendered pages and the 404 page.
// The one exception is /api/drip, the devnet faucet, which lives in dripapi.mjs: it sends
// 0.03 devnet SOL from a throwaway funder wallet so a visitor with no SOL can write once.
// It is devnet only and rate limited on chain, and its key comes from the environment.
// Every other path fetches no data, stores nothing and reads no secret.
import { handleDrip } from "./dripapi.mjs";
import { handleAsset } from "./assetapi.mjs";
import { handleCollection } from "./collectionapi.mjs";

// The rollup's public endpoint sends no CORS headers, so the page cannot call it directly. This
// route forwards the page's JSON-RPC to the devnet rollup from the worker, where CORS does not
// apply. It forwards only the body the page sends and returns only the answer: no key, no secrets.
// What this relay will carry. The page's own wallet code asks for accounts, blockhashes, fee
// quotes, signature status and transaction submission, and nothing else; an open JSON-RPC relay
// would also answer getProgramAccounts, requestAirdrop and anything a future method adds, which is
// not what this route is for. A method outside this list is refused here rather than forwarded.
const ROLLUP_METHODS = new Set([
  "getAccountInfo", "getMultipleAccounts", "getBalance", "getMinimumBalanceForRentExemption",
  "getLatestBlockhash", "getBlockhash", "isBlockhashValid", "getSlot", "getBlockHeight",
  "getEpochInfo", "getHealth", "getVersion", "getGenesisHash", "getFeeForMessage",
  "getRecentPrioritizationFees", "getSignatureStatuses", "getTransaction", "getSignaturesForAddress",
  "simulateTransaction", "sendTransaction",
]);
const ROLLUP_BODY_LIMIT = 128 * 1024;

async function handleRollup(request) {
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  // Same origin only, when the caller states one. A browser always does; a page on another site
  // would otherwise be able to spend this route's reach for its own traffic.
  const origin = request.headers.get("origin");
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch (e) { host = null; }
    if (host !== new URL(request.url).host) {
      return new Response(JSON.stringify({ error: "this route answers this site only" }), {
        status: 403,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
  }
  // A browser states where the request came from; a script need not, so the fetch metadata is
  // checked as well, and the declared length before anything is read into memory.
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return new Response(JSON.stringify({ error: "this route answers this site only" }), {
      status: 403,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  const declared = Number(request.headers.get("content-length") || "0");
  if (declared > ROLLUP_BODY_LIMIT) {
    return new Response(JSON.stringify({ error: "request body too large" }), {
      status: 413,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  const body = await request.text();
  if (body.length > ROLLUP_BODY_LIMIT) {
    return new Response(JSON.stringify({ error: "request body too large" }), {
      status: 413,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  let asked = null;
  try { asked = JSON.parse(body); } catch (e) { asked = null; }
  const calls = Array.isArray(asked) ? asked : [asked];
  for (const call of calls) {
    const method = call && typeof call.method === "string" ? call.method : null;
    if (!method || !ROLLUP_METHODS.has(method)) {
      return new Response(JSON.stringify({ error: `this route does not carry ${method || "that request"}` }), {
        status: 400,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
  }
  let upstream;
  try {
    upstream = await fetch("https://devnet.magicblock.app", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "the rollup did not answer" }), {
      status: 502,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
//
// Pages applies _headers to static files only, so a response built here carries the same
// protections by hand. Keep this list identical to _headers.
const PROTECT = {
  "content-security-policy": "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://api.devnet.solana.com https://api-t.devnet.solana.com https://solana-devnet.rpc.thirdweb.com; manifest-src 'self'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

// The id in the path is checked before the shell is served. A mint has to look like a
// base58 public key and a room id has to be digits, so /check/abc and /room/<mint>/abc get
// the 404 page instead of the front page with a 200 that says nothing is wrong.
// The room address has to look like a room before app.js runs: the served shell shows the home hero
// otherwise. This is the same sentence renderRoomPage writes into the card, character for character,
// so nothing changes on screen when the app takes over.
const COLD_READ = "reading the program accounts from devnet… this is a cold read of every room and verdict account on the program, so it takes a few seconds. Nothing is wrong with the page, and the stamp below is written from what this read returns.";
const esc = (v) =>
  String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ROOM_ID = /^\d{1,20}$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // A shared link is a card before it is a page: the crawler that unfurls it does not run
    // the app, so the tags have to be in the HTML the worker returns. The facts come from
    // data/cards.json, written by the build from the same chain read the pages use, and a
    // room the build does not know gets a generic card rather than a guessed score.
    const cardMeta = async (key, kind, fallbackTitle, fallbackDesc) => {
      let c = null;
      try {
        const res = await env.ASSETS.fetch(new URL("/data/cards.json", url));
        if (res.ok) {
          const cards = await res.json();
          c = ((kind === "room" ? cards.rooms : cards.players) || {})[key] || null;
        }
      } catch (e) {
        c = null;
      }
      const title = esc(c && c.title ? c.title : fallbackTitle);
      const desc = esc(c && c.description ? c.description : fallbackDesc);
      return `<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Trutinar">
<meta property="og:url" content="${esc(url.href)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${desc}">`;
    };
    // The room shape, applied before the shell leaves the worker: the room view is the visible one,
    // its heading and mint come from the address, and the card already carries the cold-read line.
    const roomShape = (html, mint, id) =>
      html
        .replace('<main id="view-room">', '<main id="view-room" class="hidden">')
        .replace('<main id="view-roompage" class="hidden">', '<main id="view-roompage">')
        .replace('<h1 class="big" id="rr-title">Room</h1>', `<h1 class="big" id="rr-title">Room ${esc(id)}</h1>`)
        .replace('<span class="mono" id="rr-mint"></span>', `<span class="mono" id="rr-mint">${esc(mint)}</span>`)
        .replace('<div id="rr-body" style="margin-top:16px"><div class="note">reading…</div></div>',
                 `<div id="rr-body" style="margin-top:16px"><div class="note">${COLD_READ}</div></div>`);
    const shell = async (meta = "", roomRef = null) => {
      let html = await (await env.ASSETS.fetch(new URL("/index.html", url))).text();
      if (roomRef) html = roomShape(html, roomRef.mint, roomRef.id);
      const body = meta ? html.replace("<!--OG-->", meta) : html;
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...PROTECT },
      });
    };
    const notFound = async () => {
      const res = await env.ASSETS.fetch(new URL("/404.html", url));
      return new Response(res.body, {
        status: 404,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...PROTECT },
      });
    };
    if (url.pathname === "/api/drip" || url.pathname === "/api/drip/") return handleDrip(request, env);
    if (url.pathname === "/api/asset" || url.pathname === "/api/asset/") return handleAsset(request, env);
    if (url.pathname === "/api/collection" || url.pathname === "/api/collection/") return handleCollection(request, env);
    if (url.pathname === "/api/er" || url.pathname === "/api/er/") return handleRollup(request);
    const room = url.pathname.match(/^\/room\/([^/]+)\/([^/]+)\/?$/);
    if (request.method === "GET" && room) {
      if (!(MINT.test(room[1]) && ROOM_ID.test(room[2]))) return notFound();
      return shell(
        await cardMeta(
          `${room[1]}:${room[2]}`,
          "room",
          `Room ${room[2]} — Trutinar`,
          "A room on devnet: two seats, one ruling each, written to chain when both are in."
        ),
        { mint: room[1], id: room[2] }
      );
    }
    // Only a base58 key is a player route. Any other /player/... path is left to the static
    // asset, so /player/index.html resolves like every other listed file.
    const player = url.pathname.match(/^\/player\/([^/]+)\/?$/);
    if (request.method === "GET" && player && MINT.test(player[1])) {
      return shell(
        await cardMeta(player[1], "player", `Player ${player[1].slice(0, 4)}…${player[1].slice(-4)} — Trutinar`, "Every seat this devnet key has taken, with the vote and the time.")
      );
    }
    // An allowlist, not a denylist: a path is published only if it names a directory this site is
    // made of, or a file at the root with an extension a page can use. Everything else answers 404,
    // including the build and test trees that used to be served with their internal paths and key
    // file names in them. A file has to be named here to be public.
    const PUBLIC_DIRS = ["/room/", "/check/", "/player/", "/ledger/", "/record/", "/replay/", "/proof/", "/er/", "/how/", "/collection/", "/data/", "/badge/", "/fonts/", "/img/", "/vendor/", "/docs/", "/pin/", "/verdict/", "/reader/", "/outcomes/", "/wallets/"];
    // Named one by one, not by extension: the pages load these files, and the worker's own modules
    // (the faucet, the asset and collection routes, the drip core) are server code that no page
    // asks for, so they are not on the list. An extension rule published them by accident.
    const PUBLIC_ROOT = new Set([
      "/404.html", "/index.html", "/robots.txt", "/styles.css", "/seal.svg",
      "/app.js", "/wallet.js", "/card.js", "/check-live.js", "/decoders.generated.js",
      "/evidence.js", "/fairness.js", "/foundation.js", "/ledgerblock.js", "/mintasset.js",
      "/outcomes.js", "/record.js", "/recordblock.js", "/roundpanel.js", "/wallets.js",
    ]);
    const path = url.pathname;
    const isPublic =
      path === "/" ||
      PUBLIC_ROOT.has(path) ||
      PUBLIC_DIRS.some((d) => path.startsWith(d));
    if (!isPublic) return notFound();
    const res = await env.ASSETS.fetch(request);
    // A mint with no prerendered page gets the same live page as the ones that have one.
    const check = url.pathname.match(/^\/check\/([^/]+)\/?$/);
    if (res.status === 404 && request.method === "GET" && check && MINT.test(check[1])) {
      return shell();
    }
    return res;
  },
};
