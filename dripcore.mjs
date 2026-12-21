// Minimal, dependency-free Solana transaction builder for one instruction pair:
// a memo (which is how the faucet keeps its own book on chain) and a SystemProgram transfer.
// No node built-ins are used, so the same file runs inside the Pages worker and in a local
// test with node. Nothing secret lives here; the key is passed in.

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58decode(str) {
  if (typeof str !== "string" || str.length === 0 || str.length > 64) return null;
  const map = {};
  for (let i = 0; i < ALPHABET.length; i++) map[ALPHABET[i]] = i;
  let num = 0n;
  for (const ch of str) {
    const v = map[ch];
    if (v === undefined) return null;
    num = num * 58n + BigInt(v);
  }
  const bytes = [];
  while (num > 0n) {
    bytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  bytes.reverse();
  let zeros = 0;
  while (zeros < str.length && str[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes]);
}

export function b58encode(bytes) {
  let num = 0n;
  for (const b of bytes) num = num * 256n + BigInt(b);
  let out = "";
  while (num > 0n) {
    out = ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

function shortvec(n) {
  const out = [];
  let v = n;
  for (;;) {
    if (v < 0x80) {
      out.push(v);
      return Uint8Array.from(out);
    }
    out.push((v & 0x7f) | 0x80);
    v >>= 7;
  }
}

function cat(...parts) {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function u64le(n) {
  const out = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function toB64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

const SYSTEM = new Uint8Array(32); // 11111111111111111111111111111111
const MEMO = b58decode("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

// The private half of an Ed25519 key can only be imported as PKCS#8, so wrap the raw seed.
const PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

async function sign(seed, message) {
  const der = cat(PKCS8_PREFIX, seed);
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, message));
}

// One memo instruction (signed by the sender, so it can never be forged by a third party)
// followed by one lamport transfer. Returns the fully signed transaction as base64.
export async function buildTransferTx({ secretKey, to, lamports, blockhash, memo }) {
  const seed = secretKey.slice(0, 32);
  const from = secretKey.slice(32, 64);
  const toBytes = b58decode(to);
  if (!toBytes || toBytes.length !== 32) throw new Error("bad recipient");
  if (blockhash.length !== 32) throw new Error("bad blockhash");
  const memoData = new TextEncoder().encode(memo);

  const message = cat(
    Uint8Array.from([1, 0, 2]), // one signer, no readonly signers, two readonly unsigned (system, memo)
    shortvec(4),
    from,
    toBytes,
    SYSTEM,
    MEMO,
    blockhash,
    shortvec(2),
    // memo: program 3, one account (the sender), data
    Uint8Array.from([3]),
    shortvec(1),
    Uint8Array.from([0]),
    shortvec(memoData.length),
    memoData,
    // transfer: program 2, accounts [from, to], data = u32 index 2 + u64 lamports
    Uint8Array.from([2]),
    shortvec(2),
    Uint8Array.from([0, 1]),
    shortvec(12),
    Uint8Array.from([2, 0, 0, 0]),
    u64le(lamports),
  );

  const signature = await sign(seed, message);
  return toB64(cat(shortvec(1), signature, message));
}
