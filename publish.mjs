// What this site publishes, in one place. The worker refuses every other path, and the pin
// manifest lists exactly this set, so the manifest cannot claim a path the host does not serve
// and cannot leave out a path it does. Both the worker and scripts/pin.mjs import this file.
export const PUBLIC_DIRS = [
  "/room/", "/check/", "/player/", "/ledger/", "/record/", "/replay/", "/proof/", "/er/", "/how/",
  "/collection/", "/data/", "/badge/", "/fonts/", "/img/", "/vendor/", "/docs/", "/pin/",
  "/verdict/", "/reader/", "/outcomes/", "/wallets/",
];

// Named one by one, not by extension: the pages load these files, and the worker's own modules
// (the faucet, the asset and collection routes, the drip core, this file) are server code that no
// page asks for. An extension rule published them by accident.
export const PUBLIC_ROOT = new Set([
  "/404.html", "/index.html", "/robots.txt", "/styles.css", "/seal.svg",
  "/app.js", "/wallet.js", "/card.js", "/check-live.js", "/decoders.generated.js",
  "/evidence.js", "/fairness.js", "/foundation.js", "/ledgerblock.js", "/mintasset.js",
  "/outcomes.js", "/record.js", "/recordblock.js", "/roundpanel.js", "/wallets.js",
]);

/** True when a repo-relative path is one the site publishes. */
export const isPublished = (rel) => {
  const p = "/" + rel.split("\\").join("/");
  return PUBLIC_ROOT.has(p) || PUBLIC_DIRS.some((d) => p.startsWith(d));
};
