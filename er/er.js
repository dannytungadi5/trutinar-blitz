const ROOM = "AjXbY3sbXbp97mRnAYq5yeK87p2tSaGAyAW59v3q979B";
const BASE = "https://api.devnet.solana.com";
const PROGRAM = "Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni";
document.getElementById("room-link").href = "https://explorer.solana.com/address/" + ROOM + "?cluster=devnet";
const b58 = (bytes) => {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let out = ""; while (n > 0n) { out = A[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = "1" + out; else break; }
  return out;
};
async function read(url) {
  // A read that never answers must not leave the page saying "reading…" for ever.
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 7000);
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [ROOM, { encoding: "base64", commitment: "confirmed" }] }), signal: ac.signal }).finally(() => clearTimeout(timer));
  const j = await r.json();
  const v = j && j.result && j.result.value;
  if (!v) return null;
  const raw = atob(v.data[0]);
  const bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return { owner: v.owner, data: bytes };
}
(async () => {
  const set = (id, text) => { document.getElementById(id).textContent = text; };
  // The base layer is read live, in this browser. The rollup's public endpoint does not
  // answer a browser read (it sends no CORS headers), so that row states what was observed
  // when the run was made instead of pretending to be live.
  set("er-owner", "not readable from a browser: the rollup endpoint sends no CORS headers. Read at the time of the run: the rollup served this room as Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni, this program's account, which is what makes the writes above rollup writes.");
  const base = await read(BASE).catch(() => null);
  if (!base) { set("base-owner", "could not read the base layer right now"); }
  else {
    set("base-owner", base.owner + (base.owner === PROGRAM ? " (this program)" : " (the delegation program: still delegated)"));
    const d = base.data.subarray(8);
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const seats = [];
    for (let i = 0; i < 8; i++) { const o = 99 + i * 42; const p = b58(d.subarray(o, o + 32)); if (!p.startsWith("1111")) seats.push(p.slice(0, 6) + "… voted " + (d[o + 32] === 1 ? "RUG" : d[o + 32] === 2 ? "REAL" : "nothing yet")); }
    set("base-state", "state " + d[74] + " · " + (seats.length ? seats.join(" · ") : "no seats") + " · window ended " + new Date(Number(dv.getBigInt64(91, true)) * 1000).toISOString());
  }
})();
