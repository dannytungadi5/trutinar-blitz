// Account reading: RPC calls plus the labels the UI prints. The byte layouts live in
// decoders.generated.js, which is generated from docs/account-fields.json.
import { decodeAccount, decodeRoom, decodeVerdict, ROOM_SIZE, VERDICT_SIZE, PRE_REDEPLOY_SIZES } from "./decoders.generated.js";
import { NETWORK, scoreAtOpen } from "./foundation.js";

export { decodeAccount, decodeRoom, decodeVerdict, ROOM_SIZE, VERDICT_SIZE, PRE_REDEPLOY_SIZES };

export async function rpc(method, params) {
  const res = await fetch(NETWORK.rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`rpc answered ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || "rpc error");
  return json.result;
}

export async function fetchAccount(address) {
  const result = await rpc("getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]);
  return result?.value || null;
}

export function accountFromBase64(data) {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  // The program has written verdict accounts in two lengths: 228 bytes now, and 212 before the
  // disclaimer grew and the bump byte was added. The 212 byte account carries the same fields at
  // the same offsets (checked against a real one: mint, room id, close time, votes, split_bps and
  // evidence hash all land where the 228 byte layout puts them), so it is decoded rather than
  // labelled, and the record says which length it came from.
  if (bytes.length === 212) {
    const padded = new Uint8Array(228);
    padded.set(bytes);
    const rec = decodeAccount(padded);
    return { ...rec, short_layout: true, bytes: 212 };
  }
  return decodeAccount(bytes);
}

/**
 * Every room or verdict account the program owns, read in one call per size.
 *
 * A size may be given as a list. The program has written verdict accounts in two layouts: 228
 * bytes for the current one, and 212 bytes for the three written before the account grew. Asking
 * for one size silently dropped those three, so every caller now asks for both and gets the union.
 */
export async function loadProgramAccounts(size) {
  const sizes = Array.isArray(size) ? size : [size];
  const per = await Promise.all(
    sizes.map((s) => rpc("getProgramAccounts", [NETWORK.program, { encoding: "base64", filters: [{ dataSize: s }] }]))
  );
  const seen = new Map();
  for (const result of per) {
    for (const r of result || []) {
      if (seen.has(r.pubkey)) continue;
      seen.set(r.pubkey, { address: r.pubkey, rec: accountFromBase64(r.account.data[0]) });
    }
  }
  return [...seen.values()];
}

/**
 * Every account the program owns, in one call, bucketed by its length.
 *
 * The docket used to ask for rooms and for each verdict size separately, and devnet rate-limits
 * getProgramAccounts per method: the third call of that burst came back 429 and the list failed.
 * One unfiltered call returns all of them (~112 KB today), so a burst has nothing to trip, and
 * the decoder already tells the sizes apart.
 */
export async function loadProgramAccountsAll() {
  const rows = await rpc("getProgramAccounts", [NETWORK.program, { encoding: "base64" }]);
  const rooms = [];
  const verdicts = [];
  for (const r of rows || []) {
    const rec = accountFromBase64(r.account.data[0]);
    const item = { address: r.pubkey, rec };
    if (rec.kind === "room") rooms.push(item);
    else if (rec.kind === "verdict") verdicts.push(item);
  }
  return { rooms, verdicts };
}

/**
 * The room accounts, then each verdict size, one call at a time.
 *
 * Three getProgramAccounts calls fired at once are a burst, and devnet rate-limits per method:
 * the third one came back 429 "Too many requests for a specific RPC call" and the whole list
 * failed. So the calls go out one after the other with a short gap, and a call that still comes
 * back refused is tried once more after a longer pause before the page says it could not read.
 */
export async function loadRoomsAndVerdicts() {
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  let last = null;
  // The quota on this method clears in about fifteen seconds, so the pauses are sized for that
  // rather than for a hiccup: 6s, then 12s. Under normal conditions nothing waits at all.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await loadProgramAccountsAll();
    } catch (e) {
      last = e;
      if (attempt < 3) {
        const wait = attempt * 6000;
        console.warn(`room list: the program read was refused (${(e && e.message) || e}); trying again in ${wait / 1000}s`);
        await pause(wait);
      }
    }
  }
  throw last;
}

/** The verdict the VerdictSubmitted event would carry, if the transaction is still fetchable. */
export async function signalTagFor(roomAddress) {
  try {
    const sigs = await rpc("getSignaturesForAddress", [roomAddress, { limit: 20 }]);
    for (const s of sigs || []) {
      const tx = await rpc("getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
      const logs = tx?.meta?.logMessages || [];
      const hit = logs.find((l) => l.includes("VerdictSubmitted"));
      if (hit) return { ok: true, signature: s.signature, log: hit };
    }
    return { ok: false, reason: "signal not recorded on the account" };
  } catch (e) {
    return { ok: false, reason: "signal not recorded on the account", detail: e.message };
  }
}

// Mode byte 0 is a two-seat PUBLIC room and byte 1 is a practice (solo) round. The word "live"
// is a room STATE, not a mode, so it is not used here: one name per value, on every page and in
// outcomes.json, which is why this table is the only place the names are written.
export const MODE_NAMES = { 0: "public", 1: "practice", 2: "solo" };
export const STATE_NAMES = { 0: "open", 1: "live", 2: "closing", 3: "recorded" };
export const VOTE_NAMES = { 0: "no vote", 1: "rug", 2: "real" };

export const scoreLabel = (stored) => {
  const s = scoreAtOpen(stored);
  return s.value === null ? s.reason : s.value.toFixed(1);
};
