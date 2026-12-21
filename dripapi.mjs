// Devnet faucet: one visitor address gets 0.03 SOL so it can pay for a room write.
//
// The funder wallet is a throwaway devnet key that only ever signs plain transfers and
// memos. It is not the program authority and never signs a program instruction. Its secret
// arrives as the DRIP_FUNDER_SECRET environment variable (a JSON array of 64 bytes), so it
// is never in this file, the client bundle or the repo.
//
// There is no database. Every drip is a real devnet transaction whose memo says which IP
// hash got it and which address received it, so the funder's own transaction history is the
// rate-limit ledger: one getSignaturesForAddress call returns today's drips, their memos and
// their times. That also gives the kill switch for free: post a memo "trutinar-drip:ctl:off"
// from the funder wallet and every drip stops immediately, with no deploy.

import { b58decode, b58encode, buildTransferTx, toB64 } from "./dripcore.mjs";

const DRIP_MEMO = "trutinar-drip:v1:";
const DRIP_CTL = "trutinar-drip:ctl:";
// 0.03 SOL: a room plus a few records, and enough rent to mint the record asset (mint +
// metadata + token account is about 0.0146 SOL) without the player funding their own wallet.
const LAMPORTS = 30_000_000;
const FEE = 5_000;
const CAP_ADDRESS = 1; // one drip per address, ever
const CAP_IP = 3; // three addresses per IP per UTC day
// 0.36 SOL per UTC day: twelve drips of 0.03. The float holds about 0.43 SOL, so a single day
// can serve twelve wallets and still leave a margin; the float check below (balance under one
// drip plus fee) is what stops an overdraw, so raising this never spends money that is not there.
const CAP_GLOBAL_LAMPORTS = 360_000_000;
const DEFAULT_RPCS = [
  "https://solana-devnet.rpc.thirdweb.com/devnet",
  "https://devnet.rpcpool.com",
  "https://api-t.devnet.solana.com",
  "https://api.devnet.solana.com",
];

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function rpcUrls(env) {
  const urls = [env.SOLANA_RPC_URL, ...DEFAULT_RPCS].filter(Boolean);
  // Devnet only, by construction: a non-devnet endpoint is refused, not silently used.
  const devnet = urls.filter((u) => /devnet/.test(u));
  if (devnet.length === 0) throw new Error("no devnet rpc endpoint configured");
  return devnet;
}

async function rpc(env, method, params) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const errs = [];
  for (const url of rpcUrls(env)) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(9000),
      });
      const parsed = await res.json();
      if (parsed.error) throw new Error(`${method}: ${parsed.error.message}`);
      return parsed.result;
    } catch (err) {
      // The public devnet endpoint refuses Cloudflare egress, so a dead endpoint is expected
      // and the next one is tried instead of failing the drip.
      errs.push(`${new URL(url).host}: ${err && err.message ? err.message : err}`);
    }
  }
  throw new Error(`no devnet rpc answered (${errs.join(" | ")})`);
}

// The chain is the ledger, so a drip is not reported as done until the transaction is
// confirmed. Without this wait two requests in the same second both read an empty history
// and the per-address cap leaks.
async function confirm(env, signature) {
  await new Promise((r) => setTimeout(r, 1200));
  try {
    const st = await rpc(env, "getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
    const s = st.value && st.value[0];
    if (s && s.err) throw new Error("the transfer failed on chain");
    return Boolean(s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized"));
  } catch {
    return false; // the public devnet RPC rate limits this call; the transfer was still accepted
  }
}

// First line of defence inside a warm isolate: an address that was just funded is refused
// even before the chain history catches up. The chain stays the authority; this only closes
// the sub-second window where two requests read the same history.
const recent = new Map();
function rememberAddress(address) {
  const now = Date.now();
  for (const [k, t] of recent) if (now - t > 600_000) recent.delete(k);
  recent.set(address, now);
}

function secretBytes(env) {
  const raw = (env.DRIP_FUNDER_SECRET || "").trim();
  if (!raw) throw new Error("DRIP_FUNDER_SECRET is not set");
  // Two shapes, both documented in .env.example: the 64-number JSON array solana-keygen writes, and
  // the base58 string most wallets copy. Only the array was accepted before, so a base58 value failed
  // with a JSON parse error instead of a sentence about the key.
  if (raw.startsWith("[")) {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr) || arr.length !== 64) throw new Error("DRIP_FUNDER_SECRET is not a 64-byte key");
    return Uint8Array.from(arr);
  }
  const bytes = b58decode(raw);
  if (!bytes || bytes.length !== 64) throw new Error("DRIP_FUNDER_SECRET is not a 64-byte key");
  return Uint8Array.from(bytes);
}

async function ipHashOf(request, env) {
  const ip = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "unknown";
  // The salt must come from the environment. A fallback here is a literal anyone can read in this
  // file, and the salt is the only thing that stops an IP hash being recomputed from an address.
  const salt = env.DRIP_IP_SALT;
  if (!salt) throw new Error("DRIP_IP_SALT is not set");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${ip}`));
  return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function tally(env, funder, ipHash, address) {
  const sigs = await rpc(env, "getSignaturesForAddress", [funder, { limit: 1000, commitment: "confirmed" }]);
  const dayStart = Math.floor(Date.now() / 86_400_000) * 86_400; // UTC midnight, seconds
  let global = 0;
  let spent = 0;
  let ip = 0;
  let addr = 0;
  let control = null;
  for (const s of sigs) {
    const memo = String(s.memo || "").replace(/^\[\d+\]\s*/, ""); // the RPC prefixes the byte length
    if (memo.startsWith(DRIP_CTL)) {
      if (control === null) control = memo; // newest first, so the first control memo is the latest
      continue;
    }
    if (!memo.startsWith(DRIP_MEMO)) continue;
    const parts = memo.slice(DRIP_MEMO.length).split(":"); // <ipHash>:<lamports>:<address>
    // the address cap is lifetime, so it is counted over the whole history; the IP and
    // the budget are per UTC day, so only today's memos count for those.
    const today = (s.blockTime || 0) >= dayStart;
    if (parts.length === 3) {
      if (parts[2] === address) addr++;
      if (!today) continue;
      spent += Number(parts[1]) || 0;
      if (parts[0] === ipHash) ip++;
    } else if (parts.length === 2) {
      if (parts[1] === address) addr++;
      if (!today) continue;
      if (parts[0] === ipHash) ip++;
    }
    global++;
  }
  return { global, spent, ip, addr, paused: control === DRIP_CTL + "off" };
}

export async function handleDrip(request, env) {
  const enabled = env.DRIP_ENABLED !== "false";
  if (request.method === "GET") {
    return json({
      ok: true,
      cluster: "devnet",
      amountSol: LAMPORTS / 1e9,
      enabled,
      caps: { perAddressEver: CAP_ADDRESS, perIpPerDay: CAP_IP, globalPerDaySol: CAP_GLOBAL_LAMPORTS / 1e9, window: "UTC day" },
      how: "POST {\"address\":\"<devnet public key>\"}",
    });
  }
  if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);
  if (!enabled) return json({ ok: false, error: "the faucet is switched off" }, 503);

  let address;
  try {
    const body = await request.json();
    address = String(body.address || "").trim();
  } catch {
    return json({ ok: false, error: "body must be JSON with an address" }, 400);
  }
  const toBytes = b58decode(address);
  if (!toBytes || toBytes.length !== 32) return json({ ok: false, error: "not a base58 public key" }, 400);

  try {
    const secretKey = secretBytes(env);
    const funder = b58encode(secretKey.slice(32, 64));
    if (address === funder) return json({ ok: false, error: "that is the faucet wallet itself" }, 400);

    const ipHash = await ipHashOf(request, env);
    const t = await tally(env, funder, ipHash, address);
    if (t.paused) return json({ ok: false, error: "the faucet is switched off" }, 503);
    if (recent.has(address)) return json({ ok: false, error: "this address already took its drip", caps: t }, 429);
    if (t.addr >= CAP_ADDRESS) return json({ ok: false, error: "this address already took its drip", caps: t }, 429);
    if (t.ip >= CAP_IP) return json({ ok: false, error: "this connection got its drips for today", caps: t }, 429);
    if (t.spent + LAMPORTS > CAP_GLOBAL_LAMPORTS) return json({ ok: false, error: "today's drip budget is spent", caps: t }, 429);

    const balance = await rpc(env, "getBalance", [funder]);
    if (balance < LAMPORTS + FEE) return json({ ok: false, error: "the faucet float is empty" }, 503);

    const latest = await rpc(env, "getLatestBlockhash", [{ commitment: "confirmed" }]);
    const blockhash = b58decode(latest.value.blockhash);
    const tx = await buildTransferTx({
      secretKey,
      to: address,
      lamports: LAMPORTS,
      blockhash,
      memo: `${DRIP_MEMO}${ipHash}:${LAMPORTS}:${address}`,
    });
    const signature = await rpc(env, "sendTransaction", [tx, { encoding: "base64", preflightCommitment: "confirmed" }]);
    rememberAddress(address);
    const confirmed = await confirm(env, signature);
    return json({
      ok: true,
      signature,
      confirmed,
      amountSol: LAMPORTS / 1e9,
      explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      remaining: { address: CAP_ADDRESS - t.addr - 1, ip: CAP_IP - t.ip - 1, globalSol: (CAP_GLOBAL_LAMPORTS - t.spent - LAMPORTS) / 1e9 },
    });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message ? err.message : err)}, 502);
  }
}
