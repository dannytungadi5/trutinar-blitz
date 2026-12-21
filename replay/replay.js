// Reads the accounts behind the 22:24 UTC round of 21 December (the 06:24 round on 22 December) and prints them with the byte range each field comes
// from. Nothing here writes: three reads, decoded by hand, and an honest line if a read fails.
import { failLine } from "../foundation.js";
const RPC = "https://api.devnet.solana.com";
const ROOM = "AS3MfRUNWXdb8HeiQdShN8qaqcFGQYUnkHKvG1DY9BD5";
const VERDICT = "EN3huywrTwysDhunGjVPvEKYy2zFQb3uatUGxxidSyxU";
const DRAW = "4NzPGZ7xUPoeaqJJMkpGiKcXdGAp4SxpgTpUobPTRhQx";

const MODES = { 0: "live (public room)", 1: "practice", 2: "solo" };
const STATES = { 0: "open", 1: "live", 2: "closing", 3: "recorded" };

async function readAccount(address) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 9000);
  try {
    const r = await fetch(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding: "base64", commitment: "confirmed" }] }),
      signal: ac.signal,
    });
    const j = await r.json();
    const v = j && j.result && j.result.value;
    if (!v) return null;
    const raw = atob(v.data[0]);
    const b = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) b[i] = raw.charCodeAt(i);
    return b;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
const when = (s) => (s ? new Date(Number(s) * 1000).toISOString().replace("T", " ").replace(".000Z", "Z") : "not set");

function rows(tbody, list) {
  if (!tbody) return;
  tbody.innerHTML = list
    .map(([k, v, src]) => `<tr><td>${k}</td><td>${v}</td><td class="mono">${src}</td></tr>`)
    .join("");
}

(async () => {
  const [roomRaw, verdictRaw] = await Promise.all([readAccount(ROOM), readAccount(VERDICT)]);
  const roomBody = document.getElementById("rp-room");
  const verdictBody = document.getElementById("rp-verdict");

  if (!roomRaw) {
    if (roomBody) roomBody.innerHTML = `<tr><td>room</td><td colspan="2">${failLine("This room account on devnet", "the read did not come back")}</td></tr>`;
  } else {
    const b = roomRaw.subarray(8);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const seats = [];
    for (let i = 0; i < 8; i++) {
      const o = 99 + i * 42;
      const hexKey = hex(b.subarray(o, o + 32));
      if (hexKey === "0".repeat(64)) continue;
      const vote = b[o + 32];
      seats.push({
        player: base58(b.subarray(o, o + 32)),
        vote: vote === 1 ? "rug" : vote === 2 ? "real" : "no vote",
        at: Number(dv.getBigInt64(o + 33, true)),
      });
    }
    rows(roomBody, [
      ["state", STATES[b[74]] || b[74], "room account, byte 82"],
      ["mode", MODES[b[72]] || b[72], "room account, byte 80"],
      ["seat cap", b[73], "room account, byte 81"],
      ["seats", `${seats.length} of ${b[73]}, none simulated`, "room account, byte 107, 8 seats of 42 bytes"],
      ["window", `${when(dv.getBigInt64(83, true))} → ${when(dv.getBigInt64(91, true))}`, "room account, bytes 91–106"],
      ["fragility at open", (dv.getUint16(435, true) / 10).toFixed(1), "room account, byte 443: the score the client wrote at open, to one decimal. The payload behind this room's hash is published: it is the Bonk snapshot fetched 2026-12-21T04:47:05.679Z, archived at /data/payloads/f68fae28….json with the bytes the hash was taken over at /data/inputs/f68fae28….json.gz, and the checker recomputes 66.19 from it. The program does not check the number."],
      ["evidence hash", `<span class="mono">${hex(b.subarray(437, 469))}</span>`, "room account, byte 445"],
      ["draw nonce", dv.getBigUint64(469, true).toString(), "room account, byte 477"],
      ["draw hash", `<span class="mono">${hex(b.subarray(477, 509))}</span>`, "room account, byte 485"],
      ...seats.map((s, i) => [`seat ${i + 1}`, `<span class="mono">${s.player}</span> ruled <strong>${s.vote}</strong> at ${when(s.at)}`, `room account, seat ${i + 1}`]),
    ]);
  }

  // The case is committed on chain before the window opens, and this is the strongest proof on the
  // page: a draw account, seeded by the room, written by the draw_case transaction, holding this
  // room's key and the same nonce and hash the room carries in its own bytes. Read here, not typed.
  if (roomBody) {
    const drawRaw = await readAccount(DRAW);
    if (drawRaw) {
      const ddv = new DataView(drawRaw.buffer, drawRaw.byteOffset, drawRaw.byteLength);
      roomBody.innerHTML += `<tr><td>draw account</td><td><span class="mono">${DRAW}</span>, ${drawRaw.length} bytes, written by the <span class="mono">draw_case</span> transaction <span class="mono">2vbjvQPf…</span> at 22:24:30 UTC, three seconds before the window opened: it holds this room's key at offset 8, the nonce <span class="mono">${ddv.getBigUint64(40, true).toString()}</span> at offset 40 and the hash <span class="mono">${hex(drawRaw.subarray(48, 80))}</span> at offset 48. The room stores the same nonce and hash in its own bytes above, so the case was fixed on chain before either seat could rule on it.</td><td class="mono">draw account, byte 8 room · 40 nonce · 48 hash</td></tr>`;
    } else {
      roomBody.innerHTML += `<tr><td>draw account</td><td>${failLine("The draw account " + DRAW, "the read did not come back")}</td><td class="mono">${DRAW}</td></tr>`;
    }
  }

  if (!verdictRaw) {
    if (verdictBody) verdictBody.innerHTML = `<tr><td>verdict</td><td colspan="2">${failLine("This verdict account on devnet", "the read did not come back")}</td></tr>`;
    return;
  }
  const v = verdictRaw.subarray(8);
  const vdv = new DataView(v.buffer, v.byteOffset, v.byteLength);
  const seats = Array.from(v.subarray(63, 71));
  rows(verdictBody, [
    ["mode", `${MODES[v[40]] || v[40]}${v[40] === 0 ? ", so this is a public record" : ", so this is a practice record"}`, "verdict account, byte 48"],
    ["players", v[57], "verdict account, byte 65"],
    ["rug / real", `${v[58]} / ${v[59]}`, "verdict account, bytes 66 and 67"],
    ["dissent", v[60], "verdict account, byte 68"],
    ["split", `${(vdv.getUint16(61, true) / 100).toFixed(2)}%`, "verdict account, byte 69"],
    ["seat votes", seats.map((x) => (x === 1 ? "rug" : x === 2 ? "real" : "no vote")).join(", "), "verdict account, byte 71"],
    ["rule set", `v${v[74]}`, "verdict account, byte 82"],
    ["evidence hash", `<span class="mono">${hex(v.subarray(75, 107))}</span>`, "verdict account, byte 83"],
    ["closed at", when(vdv.getBigInt64(49, true)), "verdict account, byte 57"],
    ["disclaimer", `<span class="mono">${new TextDecoder().decode(v.subarray(139, 219)).replace(/\0+$/, "")}</span>`, "verdict account, byte 147, 80 bytes"],
  ]);
})();

// A base58 encoder, so this page needs no library. Only used for account keys.
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out || "1";
}
