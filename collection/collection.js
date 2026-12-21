// The list of ruling assets, read from the token metadata program.
//
// The chain has no "collection index" call that a page can rely on everywhere: the public devnet
// endpoint refuses getProgramAccounts from some networks, and the site's own endpoint can only
// ask the same question. So this tries the browser's own read of the program first, falls back to
// the site's endpoint, and if neither answers it says so instead of showing an empty collection.
// Whatever a player passes in ?mint= is always read straight from chain, one account at a time.
const META = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const COLLECTION = "9JdTXLCsH7XS399AvnRw8ubUpH2NEtXoXpMBqcU9FJbp";
const RPC = "https://api.devnet.solana.com";
const META_SIZE = 607;
const COLLECTION_OFFSET = 330;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const b58 = (bytes) => {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = A[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = "1" + out; }
  return out;
};
const field = (d, at, width) => new TextDecoder().decode(d.slice(at + 4, at + 4 + width)).replace(/\u0000+$/, "");

function decode(data) {
  const mint = b58(data.slice(33, 65));
  const uri = field(data, 115, 200);
  const q = uri.includes("?") ? new URLSearchParams(uri.split("?")[1]) : new URLSearchParams();
  let collAt = -1;
  for (let i = 0; i + 32 <= data.length; i++) {
    let same = true;
    for (let k = 0; k < 32; k++) if (data[i + k] !== COLLECTION_BYTES[k]) { same = false; break; }
    if (same) { collAt = i; break; }
  }
  return {
    mint,
    name: field(data, 65, 32),
    symbol: field(data, 101, 10),
    uri,
    // The verified flag sits immediately before the collection key.
    verified: collAt > 0 ? data[collAt - 1] === 1 : null,
    names_collection: collAt > 0,
    room: q.get("room"),
    record: q.get("record"),
  };
}

const COLLECTION_BYTES = (() => {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of COLLECTION) n = n * 58n + BigInt(A.indexOf(ch));
  const out = [];
  while (n > 0n) { out.push(Number(n & 0xffn)); n >>= 8n; }
  out.reverse();
  return Uint8Array.from([...new Array(32 - out.length).fill(0), ...out]);
})();

async function rpc(method, params) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  try {
    const res = await fetch(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: ac.signal,
    });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}

async function fromChainAll() {
  const rows = await rpc("getProgramAccounts", [
    META,
    { encoding: "base64", filters: [{ dataSize: META_SIZE }, { memcmp: { offset: COLLECTION_OFFSET, bytes: COLLECTION } }] },
  ]);
  return (rows || []).map((r) => decode(Uint8Array.from(atob(r.account.data[0]), (c) => c.charCodeAt(0))));
}

async function fromChainOne(mint) {
  const rows = await rpc("getMultipleAccounts", [[mint], { encoding: "base64" }]);
  const v = rows && rows.value && rows.value[0];
  if (!v) return null;
  const one = decode(Uint8Array.from(atob(v.data[0]), (c) => c.charCodeAt(0)));
  return one.mint === mint ? one : null;
}

async function fromSite() {
  const res = await fetch("/api/collection", { cache: "no-store" });
  const doc = await res.json();
  if (doc.error) throw new Error(doc.error);
  return { assets: doc.assets || [], read_at: doc.read_at };
}

function decodeMint(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const authTag = dv.getUint32(0, true);
  return {
    authority: authTag === 1 ? b58(d.slice(4, 36)) : null,
    supply: dv.getBigUint64(36, true).toString(),
    decimals: dv.getUint8(44),
  };
}

// What the collection is, read from its own mint account rather than asserted in the page.
async function fillCollectionFacts() {
  const el = $("coll-facts");
  if (!el) return;
  try {
    const res = await rpc("getAccountInfo", [COLLECTION, { encoding: "base64" }]);
    const v = res && res.value;
    if (!v) { el.textContent = "no account exists at that address"; return; }
    const m = decodeMint(Uint8Array.from(atob(v.data[0]), (c) => c.charCodeAt(0)));
    el.textContent = `its own mint account says supply ${m.supply}, decimals ${m.decimals}, mint authority ${m.authority || "none"}`;
  } catch (e) {
    el.textContent = `its own mint account could not be read (${e.message})`;
  }
}

(async () => {
  fillCollectionFacts();
  const wanted = new URLSearchParams(location.search).get("mint");
  let assets = [];
  let source = "";
  let note = "";
  const failures = [];

  // One asset named in the URL is read straight from chain, always.
  if (wanted) {
    try {
      const one = await fromChainOne(wanted);
      if (one) { assets.push(one); source = "read from chain in this browser"; }
      else failures.push("no metadata account exists for the mint in the address bar");
    } catch (e) { failures.push(`the mint in the address bar could not be read: ${e.message}`); }
  }

  try {
    const all = await fromChainAll();
    assets = all.concat(assets.filter((a) => !all.some((b) => b.mint === a.mint)));
    source = "read from chain in this browser";
  } catch (e) {
    failures.push(`this browser could not ask the program for the collection's accounts (${e.message})`);
    try {
      const site = await fromSite();
      assets = site.assets.concat(assets.filter((a) => !site.assets.some((b) => b.mint === a.mint)));
      source = `read by this site's endpoint at ${site.read_at}`;
    } catch (e2) {
      failures.push(`the site's endpoint could not ask either (${e2.message})`);
    }
  }

  if (source) {
    $("read-at").textContent = source;
    $("count").textContent = String(assets.length);
  } else {
    $("read-at").textContent = "not read";
    $("count").textContent = "not read";
  }

  if (!assets.length) {
    $("assets").innerHTML = source
      ? `<p class="col-note">The program answered and no asset names this collection yet. That is an empty list, not a failed read.</p>`
      : `<p class="col-note">No assets are shown because the collection could not be read. ${esc(failures.join(". "))}.</p>`;
    return;
  }

  const rows = assets
    .map((a) => {
      const explorer = `https://explorer.solana.com/address/${a.mint}?cluster=devnet`;
      const record = a.record
        ? `<a class="mono" href="/record/?addr=${esc(a.record)}">record ${esc(a.record.slice(0, 8))}…</a>` +
          (a.room ? `<div><a class="mono" href="/record/?addr=${esc(a.room)}">room ${esc(a.room.slice(0, 8))}…</a></div>` : "")
        : `<span class="col-note">its URI names no record</span>`;
      // The bytes, in plain words: the metadata account either carries this collection's key in
      // its collection field or it does not, and the verified byte is either 1 or 0. Nothing here
      // says the collection's authority approved the asset, because a 0 means it did not.
      const membership =
        a.names_collection === false
          ? `<span class="unverified">does not name this collection</span>`
          : a.names_collection === null || a.names_collection === undefined
          ? `<span class="col-note">not reported by the index this page fell back to; the metadata account itself is the evidence</span>`
          : a.verified
          ? "names the collection, and the collection confirms it"
          : `<span class="unverified">names the collection, but the collection has not confirmed it</span>`;
      return `<tr>
        <td><a class="mono" href="${explorer}" target="_blank" rel="noopener">${esc(a.mint.slice(0, 10))}…</a><div class="mono" style="opacity:.6">${esc(a.symbol)}</div></td>
        <td>${esc(a.name)}</td>
        <td>${record}</td>
        <td>${membership}</td>
      </tr>`;
    })
    .join("");

  $("assets").innerHTML = `<table class="assets"><thead><tr><th>asset</th><th>name</th><th>record it points at</th><th>collection membership</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="col-note">Each row is a metadata account on devnet. Open an asset on an explorer to see the same fields. The record link opens the record the asset points at; the room link opens the room that record was written in.</p>
    ${failures.length ? `<p class="col-note">Not everything could be asked: ${esc(failures.join(". "))}.</p>` : ""}`;
})();
