// One live read: the verdict account this page links to. It is this build's own two-seat public
// record, written by the program the rest of the site runs on, so the read proves a public record
// rather than a practice one and does not fall back on an earlier build. Everything else on the
// page is a link to a transaction or an account, which is already checkable by whoever opens it.
const VERDICT = "HJx2q4NSjxEKjfK1uAhCxNfwfqh4NKm7qMHLxQk4w9CJ";
const RPC = "https://api.devnet.solana.com";
const out = document.getElementById("pf-live");
const set = (t) => { if (out) out.textContent = t; };
(async () => {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 7000);
  try {
    const r = await fetch(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [VERDICT, { encoding: "base64", commitment: "confirmed" }] }),
      signal: ac.signal,
    });
    const j = await r.json();
    const v = j && j.result && j.result.value;
    if (!v) { set("the account is not there right now, so this row is not proven at the moment you read it"); return; }
    const raw = atob(v.data[0]);
    const b = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) b[i] = raw.charCodeAt(i);
    // Layout of Verdict, byte for byte: 8 byte discriminator, mint 32, room_id 8, mode 1,
    // opened_at 8, closed_at 8, player_count 1, rug 1, real 1, dissent 1, split_bps 2,
    // seats 8, simulated 1, fragility 2, rule_set_version 1, evidence_hash 32, ...
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const roomId = dv.getBigUint64(40, true).toString();
    const mode = b[48];
    const players = b[65];
    const ruleSet = b[82];
    const hash = Array.from(b.subarray(83, 115)).map((x) => x.toString(16).padStart(2, "0")).join("");
    // The account this row reads is a Verdict account, not a Room account: its first eight
    // bytes are sha256("account:Verdict"), and the room account's discriminator is different.
    // The type is named first, and the rule-set byte says whose byte it is and comes last,
    // because sitting beside the room number it read as a room field.
    set("read live from devnet just now, this build's program: verdict account for room " + roomId + " · " + b.length + " bytes · mode " + mode + (mode === 1 ? " (practice)" : " (public)") + " · " + players + " seat" + (players === 1 ? "" : "s") + " · evidence hash " + hash + " · verdict rule-set version byte " + ruleSet);
  } catch (e) {
    set("could not read the account from this browser right now: " + (e && e.name === "AbortError" ? "the node did not answer in time" : (e && e.message) || e));
  } finally {
    clearTimeout(timer);
  }
})();
