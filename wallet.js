// Browser wallet path for the devnet write. Everything here signs in the page
// with the player's own wallet: no key is ever stored, and nothing is signed on
// a server. Records written so far were signed by the project's own wallets from
// a script; no third-party visitor has signed through this file yet, and the
// README says so where it describes what is proven and what is not.
const PROGRAM = "Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni";
// Base-layer traffic goes to the public devnet endpoint from the browser. It used to go through the
// site's own worker (/api/rpc) so that a throttled shared IP would not turn into "the room could
// not be read". That route is gone as of 21 Dec 2026: the public endpoint blocks Cloudflare's
// egress addresses, so the worker got 403 "Your IP or provider is blocked from this endpoint" on
// every call and the deployed page could read nothing. A visitor's own IP is not blocked, and the
// CSP allows this origin. No key lives here either way.
const RPC = "https://api.devnet.solana.com";
// The rollup is reached through the same worker, because the public rollup endpoint sends no CORS
// headers and a page cannot call it directly. Same route shape, different upstream.
const ER_RPC = (typeof location !== "undefined" ? location.origin : "") + "/api/er";
// One devnet endpoint from a visitor's own IP is a single point of failure: an endpoint that answers
// 429 or 403, or not at all, leaves the page unable to read a room. The drip route already carries
// alternates for the same reason; these are the same kind of endpoint and the same devnet. Only the
// base endpoint falls back: the rollup has one address and a base endpoint cannot stand in for it.
const RPC_ALTERNATES = ["https://api-t.devnet.solana.com", "https://solana-devnet.rpc.thirdweb.com/devnet"];
export async function rpcFetch(input, init) {
  const url = typeof input === "string" ? input : input && input.url ? input.url : String(input);
  const tries = /devnet[.]solana[.]com/.test(url)
    ? [url, ...RPC_ALTERNATES.map((base) => url.replace(/^https:[/][/][^/]+/, base))]
    : [url];
  let last = null;
  for (const target of tries) {
    try {
      const res = await fetch(target, init);
      // 401 belongs in this list because that is the status this endpoint actually answered on
      // 21 December, twice, and it cost a round: the public devnet RPC refuses a client with 401
      // (not only with 429) when it decides to throttle it, and a 401 that is not retried is a
      // transaction that never leaves the browser. 408, 500 and 504 are the same class of "the
      // endpoint did not do its job", and all of them are retried on the alternate endpoints.
      if ([401, 403, 408, 429, 500, 502, 503, 504].includes(res.status)) {
        last = new Error(`the devnet endpoint answered ${res.status}`);
        continue;
      }
      return res;
    } catch (e) { last = e; }
  }
  throw last || new Error("the devnet endpoint did not answer");
}
const CONN_OPTS = { commitment: "confirmed", fetch: rpcFetch };
// How long the second seat waits for the host's hand-off before joining on the base layer. The
// host signs it right after opening the room, so this is a grace period for a slow approval, not
// a race between the two wallets.
const HOST_DELEGATE_WAIT_MS = 25000;
// MagicBlock's delegation program, the magic program that schedules commits, and the devnet rollup
// this build delegates to. The validator is required: a delegation that names none is accepted by
// devnet and then every rollup transaction fails, which is how this build first lost an hour.
export const DELEGATION_PROGRAM = "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh";
const MAGIC_PROGRAM = "Magic11111111111111111111111111111111111111";
const MAGIC_CONTEXT = "MagicContext1111111111111111111111111111111";
export const ER_VALIDATOR = "MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57";
// The code that builds the transaction is served by this deploy, not by a third party.
// scripts/build-vendor.mjs bundles @solana/web3.js 1.95.8 into app/vendor/ at build
// time, and this import resolves to that file. Nothing outside this site can run at
// the moment a wallet is asked to sign.
const WEB3 = "/vendor/web3.js";

import { discover, pick, problem, connect as connectWallet, address as walletAddress, signSerialized, networkCheck, networkProblem as networkProblemFor } from "./wallets.js";

let lib = null;
let chosen = null;
// The address the wallet gave us when it connected. Some wallets return it from
// connect() without setting provider.publicKey, so the page remembers it here
// instead of depending on the provider keeping that field up to date.
let connectedAddr = null;

async function web3() {
  if (!lib) {
    try {
      lib = await import(WEB3);
    } catch (e) {
      throw new Error(`the wallet library ${WEB3} could not be loaded from this site (${(e && e.message) || e}), so nothing was signed`);
    }
  }
  return lib;
}

/** The wallet this page will use: one that can sign on devnet if there is one. */
function selected() {
  if (chosen) {
    // A wallet can disappear (extension disabled) or gain devnet support on reconnect,
    // so the choice is re-checked against what is on the page now.
    const now = discover().find((x) => x.name === chosen.name && x.kind === chosen.kind);
    if (now) { chosen = now; return chosen; }
  }
  chosen = pick();
  return chosen;
}

/**
 * What this browser can do before a round starts: which wallet, and whether it can
 * sign a devnet record at all. The page asks this before the round, because the
 * honest moment to say "this wallet cannot write here" is before the ruling.
 */
export function support() {
  const sel = selected();
  if (!sel) return { ok: false, name: null, why: problem(null) };
  return { ok: !!sel.canSignDevnet, name: sel.name, why: sel.canSignDevnet ? null : problem(sel) };
}

export function walletName() {
  const sel = selected();
  return sel ? sel.name : null;
}

export function hasProvider() {
  return discover().length > 0;
}

/** The network the chosen wallet is on, asked of the wallet, and the sentence when it is not devnet. */
export async function networkProblem() {
  const sel = selected();
  if (!sel) return null;
  const check = await networkCheck(sel);
  return networkProblemFor(sel, check);
}

/**
 * The connect countdown. A phone wallet hands the visit to another app, and approving
 * there takes longer than twenty seconds often enough to matter, so the countdown only
 * runs while this page is visible: it fires on a wallet that went silent in front of the
 * visitor, not on one they were busy approving. A two minute absolute ceiling still
 * bounds a page left open in the background.
 */
function connectTimer(name, onTimeout) {
  return visibleTimer(name, { visibleLimit: 20_000, absoluteLimit: 120_000, visibleWord: "20 seconds" }, onTimeout);
}

/**
 * A budget measured in time the page was in front of the person. Both budgets use it: the
 * connect request, and the signature request, which is where a phone wallet is most likely to
 * have handed the visit to another app. The absolute ceiling still bounds a page left open.
 */
function visibleTimer(name, opts, onTimeout) {
  const VISIBLE_LIMIT = opts.visibleLimit;
  const ABSOLUTE_LIMIT = opts.absoluteLimit;
  const word = opts.visibleWord;
  const started = Date.now();
  let visible = 0;
  let last = Date.now();
  let hidden = typeof document !== "undefined" && !!document.hidden;
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    clearInterval(iv);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis);
  };
  const check = () => {
    if (done) return;
    const now = Date.now();
    if (!hidden) visible += now - last;
    last = now;
    if (visible >= VISIBLE_LIMIT) {
      stop();
      onTimeout(new Error(`${name} did not answer the ${opts.what || "connect request"} in ${word} while this page was in front of you.`));
    } else if (now - started >= ABSOLUTE_LIMIT) {
      stop();
      onTimeout(new Error(`${name} did not answer the ${opts.what || "connect request"} within ${Math.round(ABSOLUTE_LIMIT / 60000)} minutes.`));
    }
  };
  const onVis = () => {
    check();
    hidden = typeof document !== "undefined" && !!document.hidden;
    last = Date.now();
  };
  const iv = setInterval(check, 250);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);
  return stop;
}

export async function connect() {
  const sel = selected();
  if (!sel) throw new Error("no wallet in this browser");
  if (!sel.canSignDevnet) throw new Error(problem(sel));
  // A phone wallet that never answers must not leave the page saying "signing in
  // your wallet". Sixty seconds, then a plain sentence and a working Try again.
  let stopTimer = null;
  const res = await Promise.race([
    connectWallet(sel),
    new Promise((_, rej) => { stopTimer = connectTimer(sel.name, rej); }),
  ]);
  if (stopTimer) stopTimer();
  chosen = sel;
  connectedAddr = res.address;
  watchAccountChanges(sel);
  return res.address;
}

/**
 * The address for display only. A wallet that puts a publicKey on window before anyone
 * connects is still shown here, because a returning visitor wants to see which wallet the
 * page found. Nothing may gate a round or a signature on this value: it is a claim by the
 * provider, not a connection this page made.
 */
export function connectedAddress() {
  const sel = selected();
  if (!sel) return null;
  return connectedAddr || walletAddress(sel);
}

/** The address a connect resolved in this page session. The only value a round may use. */
export function confirmedAddress() {
  const sel = selected();
  if (!sel) return null;
  return connectedAddr;
}

export async function balanceLamports(address) {
  const { Connection, PublicKey } = await web3();
  const c = new Connection(RPC, CONN_OPTS);
  return withRetry(() => c.getBalance(new PublicKey(address)), "balance");
}

const disc = async (name) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`global:${name}`));
  return new Uint8Array(buf).slice(0, 8);
};

const u64 = (n) => {
  const b = new DataView(new ArrayBuffer(8));
  b.setBigUint64(0, BigInt(n), true);
  return new Uint8Array(b.buffer);
};

const cat = (...parts) => {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

async function pdas(mint, roomId) {
  const { PublicKey } = await web3();
  const programId = new PublicKey(PROGRAM);
  const mintKey = new PublicKey(mint);
  const [room] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("room"), mintKey.toBuffer(), u64(roomId)],
    programId
  );
  const [verdict] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("verdict"), mintKey.toBuffer(), u64(roomId)],
    programId
  );
  return { programId, mintKey, room, verdict };
}

export async function verdictAddress(mint, roomId) {
  const { verdict } = await pdas(mint, roomId);
  return verdict.toBase58();
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A devnet endpoint answers 429 or a JSON-RPC error under load, and a single one of those used to end
// a round: the page printed "failed to get info about account ..." and stopped. Every read, every
// blockhash and every idempotent write in the round flow now goes through this: three attempts with a
// widening wait, and only a failure that survives all three is reported as a failure.
const RETRYABLE = /429|Too Many Requests|failed to get info|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|502|503|504|blockhash not found|timed out|node is behind|not confirmed/i;
async function withRetry(fn, what = "read", attempts = 5, waitMs = 500) {
  let last = null;
  for (let i = 1; i <= attempts; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const text = `${(e && e.message) || e} ${(e && e.logs) || ""}`;
      if (!RETRYABLE.test(text) || i === attempts) throw e;
      await wait(waitMs * i);
    }
  }
  throw last;
}


/**
 * The chain is the only authority on whether a step happened. Devnet's confirmed
 * view lags often enough that confirmTransaction throws "block height exceeded"
 * for a transaction that landed anyway, so every send is followed by a status
 * poll, and the poll has the last word.
 */
async function landedOrNot(c, sig) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const res = await c.getSignatureStatus(sig, { searchTransactionHistory: true });
    const v = res && res.value;
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
      if (v.err === null) return v;
      if (v.err !== undefined) {
        const e = new Error(`transaction ${sig} landed with an error on chain: ${JSON.stringify(v.err)}`);
        e.code = "CHAIN_ERROR";
        throw e;
      }
      // An absent error value is not a clean one: keep waiting for a status this page can read.
    }
    await wait(2000);
  }
  return null;
}

/**
 * What a wallet said, said plainly. A wallet that cannot sign this transaction
 * refuses inside its own confirmation screen, and the sentence it hands back
 * ("Transaction canceled") reads like the visitor changed their mind when the
 * wallet actually declined to sign. The line names the wallet, the method that
 * was called and the wallet's own words, and says which of those happened.
 */
/**
 * The wallet signed and the cluster refused the transaction before it was broadcast. That is not
 * the wallet declining to sign: a signature exists, nothing reached the cluster, and the program's
 * own error text is the part worth reading.
 */
function clusterRefused(sel, e) {
  const name = sel ? sel.name : "the wallet";
  const raw = String((e && (e.message || e.error)) || e || "").trim() || "no message";
  const logs = e && Array.isArray(e.logs) ? e.logs.filter(Boolean).slice(-2).join(" | ") : "";
  const err = new Error(
    `${name} signed the transaction, and the cluster refused it before it was broadcast ("${raw}", method sendTransaction).${
      logs ? ` Program log: ${logs}.` : ""
    } That transaction wrote nothing, and no signature of it was recorded.`
  );
  // Marked final: this message is already the true one, and a wrapper that re-words it as
  // "nothing was signed" would be wrong, because the wallet did sign.
  err.trutinarFinal = true;
  return err;
}

function walletError(sel, method, e) {
  // An error that already names the true step is passed through untouched. Re-wrapping one is how
  // "the cluster refused it after your wallet signed" turned into "nothing was signed".
  if (e && e.trutinarFinal) return e;
  const name = sel ? sel.name : "the wallet";
  const raw = String((e && (e.message || e.error)) || e || "").trim();
  const text = raw || "no message";
  if (/cancel|reject|denied|user refused|declined/i.test(text)) {
    return new Error(
      `${name} returned "${text}" at ${method}. That is the wallet declining to sign, not this site cancelling: nothing was signed and nothing was sent.${
        sel && sel.canSignDevnet === false ? " " + problem(sel) : ""
      }`
    );
  }
  if (/simulat|execution unsuccessful|unknown transaction|decode|invalid/i.test(text)) {
    return new Error(
      `${name} could not simulate this transaction, so its Confirm button stayed disabled and it refused to sign ("${text}", method ${method}). Nothing was signed and nothing was sent.${
        sel && sel.canSignDevnet === false ? " " + problem(sel) : ""
      }`
    );
  }
  return new Error(`${name} failed at ${method}: "${text}". Nothing was signed and nothing was sent.`);
}

/**
 * The signing boundary revalidates what the connect gate proved. The gate proves a connect
 * happened in this page session; it does not prove that the thing signing now is the same
 * account on the same network. This is the one place every write passes through, so the three
 * checks live here rather than in each caller:
 *   1. an address a connect actually resolved exists in this page session;
 *   2. the wallet still reports that same account (not a switched one);
 *   3. the wallet answers devnet right now, not the network it was on at connect time.
 */
async function assertSignableNow(sel) {
  if (!connectedAddr) {
    throw new Error("no wallet is connected in this page session, so nothing was signed. Press Connect your wallet first.");
  }
  const live = walletAddress(sel);
  if (live && live !== connectedAddr) {
    throw new Error(
      `${sel.name} is now on ${live.slice(0, 4)}\u2026${live.slice(-4)}, but this page connected ${connectedAddr.slice(0, 4)}\u2026${connectedAddr.slice(
        -4
      )}. Nothing was signed: switch the wallet back to that account, or press Connect your wallet again.`
    );
  }
  // networkProblem() in this module is the async wrapper that asks the wallet itself which
  // chain it is on now; the imported networkProblemFor is the pure sentence builder.
  const prob = await networkProblem();
  if (prob) throw new Error(prob);
  return connectedAddr;
}

// A wallet that reports a new account or a disconnect while the page is open must not keep
// signing for the account this page connected. The next gate or signature then asks again.
const watched = new WeakSet();
function watchAccountChanges(sel) {
  const p = sel && sel.provider;
  if (!p || typeof p.on !== "function" || watched.has(p)) return;
  watched.add(p);
  const drop = () => {
    connectedAddr = null;
  };
  try {
    p.on("accountChanged", drop);
    p.on("disconnect", drop);
  } catch (e) {
    /* a wallet that will not take a listener is not made worse by that */
  }
}

async function sendIxs(instructions, trace, rpc = RPC) {
  const { Connection, PublicKey, Transaction, TransactionInstruction, VersionedTransaction } = await web3();
  const c = new Connection(rpc, CONN_OPTS);
  const sel = selected();
  if (!sel) throw new Error("no wallet in this browser, so nothing was signed");
  if (!sel.canSignDevnet) throw new Error(problem(sel));
  // The fee payer is the confirmed address, never the one the provider merely exposes, and
  // the three checks above run before the wallet is asked for anything.
  const me = await assertSignableNow(sel);
  // Several instructions in one transaction is still one signature and still the
  // same instructions on chain. It only removes popups.
  const ixs = instructions.map(({ keys, data }) => new TransactionInstruction({ programId: new PublicKey(PROGRAM), keys, data }));
  if (trace) trace("blockhash: asked");
  const { blockhash, lastValidBlockHeight } = await withRetry(() => c.getLatestBlockhash("confirmed"), "blockhash");
  if (trace) trace("blockhash: received");
  const tx = new Transaction({ feePayer: new PublicKey(me), recentBlockhash: blockhash });
  for (const ix of ixs) tx.add(ix);
  const method = sel.kind === "standard" ? sel.feature : "signTransaction";
  let sig = null;
  try {
    if (sel.kind === "standard") {
      // A Wallet Standard wallet is handed the exact bytes and the devnet chain it
      // must sign for. It may sign and send, or only sign.
      if (trace) trace("wallet: asked to sign");
      const vtx = new VersionedTransaction(tx.compileMessage());
      const res = await signSerialized(sel, vtx.serialize());
      if (res.sentByWallet) {
        sig = res.signature;
      } else {
        try {
          sig = await withRetry(() => c.sendRawTransaction(res.bytes, { skipPreflight: false }), "send");
        } catch (e) {
          throw clusterRefused(sel, e);
        }
      }
      if (trace) trace("cluster: transaction sent");
    } else {
      // A wallet that never answers must not leave the page spinning, and the wait must
      // not count against the person while they are in the wallet's own app approving:
      // 150 seconds of the page being visible, 5 minutes absolute.
      let stopSignTimer = null;
      if (trace) trace("wallet: asked to sign");
      const signed = await Promise.race([
        sel.provider.signTransaction(tx),
        new Promise((_, rej) => {
          stopSignTimer = visibleTimer(sel.name, { visibleLimit: 150_000, absoluteLimit: 300_000, visibleWord: "150 seconds", what: "signature request" }, rej);
        }),
      ]);
      if (stopSignTimer) stopSignTimer();
      if (trace) trace("wallet: signature returned");
      try {
        sig = await withRetry(() => c.sendRawTransaction(signed.serialize(), { skipPreflight: false }), "send");
      } catch (e) {
        throw clusterRefused(sel, e);
      }
      if (trace) trace("cluster: transaction sent");
    }
  } catch (e) {
    throw walletError(sel, method, e);
  }
  // The confirmation is its own function so it can be driven with a confirm that never
  // resolves: that branch decides whether a player can write a second record, so it has to be
  // runnable, not only readable. See scripts/unconfirmed-harness.mjs.
  try {
    return await settleSignature({
      sig,
      confirm: () => confirmByStatus(c, sig),
      poll: () => landedOrNot(c, sig),
      trace,
    });
  } catch (e) {
    // An unknown outcome carries the signature it was sent with, so the page can ask the chain
    // what happened to it before it lets anyone sign again.
    if (e && e.code === "UNCONFIRMED" && sig) e.sig = sig;
    throw e;
  }
}

/** How long this page waits for a confirmation before it stops waiting and says so. */
export const CONFIRM_WAIT_MS = 45_000;

/**
 * Confirm one signature by asking the cluster for its status, not by subscribing to it.
 *
 * confirmTransaction opens a websocket subscription and waits on it. From a browser that cannot
 * hold that socket open it does not fail fast: it sat for 37 seconds per transaction on 21 Dec,
 * which is longer than the sixty-second window the round runs in, and three of those in a row is a
 * round nobody can finish. getSignatureStatus answers the same question over plain HTTP, returns
 * the same {value:{err}} shape settleSignature reads, and does it in about a second.
 *
 * The answer is not trusted more than the subscription's: a status with no confirmationStatus yet
 * is not an answer, an absent err is not a clean one, and a status that carries an error is thrown
 * as the chain error it is. What it cannot do is hang on a socket that is not there.
 */
async function confirmByStatus(c, sig, waitMs = 30_000) {
  const until = Date.now() + waitMs;
  let last = null;
  while (Date.now() < until) {
    let res = null;
    try { res = await c.getSignatureStatus(sig, { searchTransactionHistory: true }); } catch (e) { last = e; res = null; }
    const v = res && res.value;
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
      if (v.err === null) return { value: { err: null } };
      if (v.err !== undefined) return { value: { err: v.err } };
    }
    await wait(700);
  }
  throw last || new Error("the cluster did not report this signature inside 30 seconds");
}

/**
 * The two stages after a signature exists: wait for confirmation, then poll. It returns the
 * signature only when something actually confirmed it. Otherwise it throws an error marked
 * UNCONFIRMED, because a transaction this page stopped waiting for is an unknown outcome, not a
 * failure and not a success.
 */
export async function settleSignature({ sig, confirm, poll, waitMs = CONFIRM_WAIT_MS, trace }) {
  let confirmedNow = false;
  let confirmError = null;
  let confirmExpired = false;
  if (trace) trace("confirmation: waiting");
  try {
    await Promise.race([
      Promise.resolve()
        .then(confirm)
        .then((res) => {
          // A resolved confirmation is not automatically a success, and an unreadable answer is not
          // one either. Success requires a well-formed result whose err is explicitly null. A
          // missing result, a shape this page cannot read, or a result with no err field at all is
          // an unknown outcome: it takes the UNCONFIRMED path with the signature kept, never the
          // success path. A result that does carry an error is a known failure and says so.
          const v = res && typeof res === "object" ? res.value : undefined;
          const readable = !!v && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, "err");
          if (!readable) {
            const e = new Error(
              `the confirmation returned ${res === undefined ? "nothing" : JSON.stringify(res).slice(0, 120)}, which is not a result this page can read`
            );
            e.code = "BAD_CONFIRMATION_SHAPE";
            throw e;
          }
          if (v.err === null) {
            confirmedNow = true;
          } else if (v.err === undefined) {
            // An absent error is not a clean one: this shape cannot be read as a success.
            const e = new Error(`the confirmation returned a result with no error value at all, which this page cannot read as a success`);
            e.code = "BAD_CONFIRMATION_SHAPE";
            throw e;
          } else {
            const e = new Error(`transaction ${sig} landed with an error on chain: ${JSON.stringify(v.err)}`);
            e.code = "CHAIN_ERROR";
            throw e;
          }
        }),
      wait(waitMs),
    ]);
    if (confirmedNow) {
      if (trace) trace("confirmation: confirmed");
      return sig;
    }
    if (trace) trace("confirmation: not confirmed inside the wait, polling the chain");
  } catch (e) {
    const text = String((e && e.message) || e);
    // A chain error is a known failure: it is carried through, never reclassified as unknown.
    if (e && e.code === "CHAIN_ERROR") throw e;
    confirmError = e;
    confirmExpired = (e && e.name === "TransactionExpiredBlockheightExceededError") || /block height exceeded|TransactionExpired/i.test(text);
    // An error from the confirmation read is not the transaction failing: the read that reported
    // it may be the flaky part. At 17:00 on 12 Dec a confirmation that stopped reporting sent a
    // round that had already landed into the practice fallback. The chain is asked once before
    // the page decides anything about the outcome.
    if (trace) trace(`confirmation: the wait threw, asking the chain (${text.slice(0, 90)})`);
  }
  const landed = await poll();
  if (landed) {
    if (trace) trace("confirmation: the chain has it, carrying on");
    return sig;
  }
  // The confirmation threw and the chain does not have it. That is an unknown outcome, not a
  // failure: the transaction may still land, and the page must keep the signature so it can be
  // checked later instead of telling the player it did not go through.
  if (confirmError && !confirmExpired) {
    const unknown = new Error(
      `transaction ${sig} was signed and sent, but the confirmation did not give a usable answer (${String((confirmError && confirmError.message) || confirmError)}), and the chain did not have it when this page asked. Whether it landed is unknown: nothing here claims it did, and nothing claims it did not. Check it before retrying, because a retry could write a second record: https://explorer.solana.com/tx/${sig}?cluster=devnet`
    );
    unknown.code = "UNCONFIRMED";
    unknown.sig = sig;
    throw unknown;
  }
  const unknown = new Error(
    `transaction ${sig} was sent to devnet, but this page stopped waiting for confirmation after 45 seconds and then did not find it on chain within another 90 seconds. Whether it landed is unknown: nothing here claims it did, and nothing claims it did not. Check it before retrying, because a retry could write a second record: https://explorer.solana.com/tx/${sig}?cluster=devnet`
  );
  unknown.code = "UNCONFIRMED";
  throw unknown;
}

async function sendIx(ix, trace) {
  return sendIxs([ix], trace);
}

function evidenceHashBytes(evidenceHash) {
  const given = String(evidenceHash || "").replace(/^0x/, "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(given))
    throw new Error(
      `the evidence hash behind this case is not 64 hex characters (got ${given.length}), so the record was not signed and nothing was written`
    );
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(given.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * One full round, signed by the player's wallet in this page:
 * create_room, join_room, start_room (or the room starts itself), submit_verdict,
 * then after window + grace: close_room and record_result paid by the player.
 * onStatus(text) is called with plain sentences for the screen.
 */
import { buildAssetInstructions, associatedAddress, COLLECTION_MINT, MINT_SPACE } from "./mintasset.js";

/**
 * What the asset instructions cost on devnet, with a small cushion: measured 13,578,950 lamports
 * for the four accounts (mint, token, edition, metadata) plus a 10,000 fee, and this adds 121,050
 * lamports (0.000121 SOL) so rent drift does not refuse a mint that would have gone through. The
 * page prints this same figure, from this constant, so the balance check and the copy cannot
 * disagree. Measured 2026-12-11 on devnet.
 */
export const ASSET_COST_LAMPORTS = 13_700_000;

/** The site's devnet faucet, asked once per address. */
export async function requestDrip(address) {
  const res = await fetch("/api/drip", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
  return res.json();
}

/**
 * Mint the ruling as an asset in the player's own wallet.
 *
 * It is a pointer, not a copy: the name, the symbol and a URI served from the record itself.
 * One token, decimals 0, supply 1, and the mint authority is gone at the end, so nobody can
 * mint a second one from that mint. The wallet pays the rent (0.013579 devnet SOL measured),
 * which is what the faucet's 0.03 is for. Nothing is signed on a server.
 */
export async function mintAsset({ room, record, onStatus }) {
  const lib = await web3();
  const { Connection, PublicKey, Transaction, VersionedTransaction, Keypair } = lib;
  const sel = selected();
  if (!sel) throw new Error("no wallet in this browser, so nothing was signed");
  if (!sel.canSignDevnet) throw new Error(problem(sel));
  const me = await assertSignableNow(sel);
  const say = (t) => { if (onStatus) onStatus(t); };

  // What the asset will say is what the record says: the words come from the endpoint that
  // reads the record, not from this page's memory of it.
  say("reading the record from devnet");
  const doc = await (await fetch(`/api/asset?room=${room}&record=${record}`)).json();
  if (doc.error) throw new Error(doc.error);

  const bal = await balanceLamports(me);
  if (bal < ASSET_COST_LAMPORTS) {
    throw new Error(
      `this wallet holds ${(bal / 1e9).toFixed(4)} devnet SOL and the mint needs at most ${(ASSET_COST_LAMPORTS / 1e9).toFixed(4)}, which is the figure the page prints. ` +
        `The faucet on this site sends 0.03 devnet SOL to an address once, so top up first and try again.`
    );
  }

  const c = new Connection(RPC, CONN_OPTS);
  const rent = await withRetry(() => c.getMinimumBalanceForRentExemption(MINT_SPACE), "rent");
  const mint = Keypair.generate();
  const ixs = buildAssetInstructions(lib, {
    player: me,
    mint: mint.publicKey.toBase58(),
    rentLamports: rent,
    name: doc.name,
    symbol: doc.symbol,
    uri: `${location.origin}/api/asset?room=${room}&record=${record}`,
    collection: COLLECTION_MINT,
  });
  const { blockhash, lastValidBlockHeight } = await withRetry(() => c.getLatestBlockhash("confirmed"), "blockhash");
  const tx = new Transaction({ feePayer: new PublicKey(me), recentBlockhash: blockhash });
  for (const ix of ixs) tx.add(ix);
  tx.partialSign(mint);

  const method = sel.kind === "standard" ? sel.feature : "signTransaction";
  let sig = null;
  say("sign: one transaction, six instructions, one popup");
  try {
    if (sel.kind === "standard") {
      const vtx = new VersionedTransaction(tx.compileMessage());
      vtx.sign([mint]);
      const res = await signSerialized(sel, vtx.serialize());
      sig = res.sentByWallet ? res.signature : await withRetry(() => c.sendRawTransaction(res.bytes, { skipPreflight: false }), "send");
    } else {
      let stopSignTimer = null;
      const signed = await Promise.race([
        sel.provider.signTransaction(tx),
        new Promise((_, rej) => {
          stopSignTimer = visibleTimer(
            sel.name,
            { visibleLimit: 150_000, absoluteLimit: 300_000, visibleWord: "150 seconds", what: "signature request" },
            rej
          );
        }),
      ]);
      if (stopSignTimer) stopSignTimer();
      sig = await withRetry(() => c.sendRawTransaction(signed.serialize(), { skipPreflight: false }), "send");
    }
  } catch (e) {
    throw walletError(sel, method, e);
  }
  say("sent, waiting for the chain to confirm");
  // The same confirmation path a record write uses: if the wait runs out and the chain does not
  // show it, the answer is unknown, not "minted".
  const mintAddress = mint.publicKey.toBase58();
  try {
    await settleSignature({
      sig,
      confirm: () => confirmByStatus(c, sig),
      poll: () => landedOrNot(c, sig),
    });
  } catch (e) {
    // An unknown outcome carries what a later check needs: the signature it was sent with and the
    // mint it would have created. Without these a retry could mint a second asset.
    e.sig = sig;
    e.mint = mintAddress;
    throw e;
  }
  return { signature: sig, mint: mintAddress, tokenAccount: associatedAddress(lib, me, mint.publicKey).toBase58() };
}

/**
 * What the chain says about an attempt that ended unknown, asked before anything is signed again.
 * "landed" means the asset exists and no retry is allowed; "not found" means the chain shows
 * neither the transaction nor the mint, so a fresh attempt cannot duplicate it; "unknown" means
 * the chain could not be read and the page must not guess either way.
 */
export async function mintOutcome({ sig, mint }) {
  const { Connection, PublicKey } = await web3();
  const c = new Connection(RPC, CONN_OPTS);
  let readFailed = false;
  try {
    const st = await c.getSignatureStatus(sig, { searchTransactionHistory: true });
    const v = st && st.value;
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
      return { state: v.err ? "landed-failed" : "landed", mint };
    }
  } catch (e) {
    readFailed = true;
  }
  try {
    const info = await withRetry(() => c.getAccountInfo(new PublicKey(mint)), "account");
    if (info) return { state: "landed", mint };
  } catch (e) {
    readFailed = true;
  }
  return { state: readFailed ? "unknown" : "not found", mint };
}

/**
 * What the chain says about a record write that ended unknown, asked before anything is signed
 * again. This is the same guard mintOutcome gives the asset mint, for the thing a retry here would
 * duplicate: the record.
 *
 *   "landed"           the verdict account exists, so the record was written; no retry is allowed
 *   "landed-no-record" the ruling is in the room but no record account exists, so a retry cannot
 *                      duplicate a record; the page says that before it allows one
 *   "not found"        the chain shows neither the transaction nor the room, so a retry is safe
 *   "unknown"          the chain could not be read, so the page must not guess either way
 */
export async function recordOutcome({ sig, mint, roomId, player }) {
  const { Connection, PublicKey } = await web3();
  const c = new Connection(RPC, CONN_OPTS);
  const { room, verdict } = await pdas(mint, roomId);
  const out = { sig: sig || null, room: room.toBase58(), verdict: verdict.toBase58() };
  let readFailed = false;
  try {
    const vinfo = await withRetry(() => c.getAccountInfo(verdict), "account");
    if (vinfo) return { ...out, state: "landed" };
  } catch (e) {
    readFailed = true;
  }
  try {
    const rinfo = await withRetry(() => c.getAccountInfo(room), "account");
    if (rinfo && player) {
      const b = rinfo.data.subarray(8);
      for (let i = 0; i < 8; i++) {
        const o = 99 + i * 42;
        const p = new PublicKey(b.subarray(o, o + 32)).toBase58();
        if (p === player && b[o + 32]) return { ...out, state: "landed-no-record", seat: true };
      }
    }
  } catch (e) {
    readFailed = true;
  }
  return { ...out, state: readFailed ? "unknown" : "not found" };
}

export async function runRuling({ mint, roomId, verdict, fragilityAtOpen, evidenceHash, mode, onStatus }) {
  // Both modes write. A public room is a live room (mode byte 0). A solo round writes the
  // same six transactions with mode byte 1, which the program records as practice, so the
  // chain itself says a solo record is a practice record: one real seat, no second player.
  // Nothing here fills a seat or pretends a second player exists.
  if (mode !== "public" && mode !== "solo") {
    throw new Error(`the room mode must be "public" or "solo" to write a record (got ${JSON.stringify(mode)})`);
  }
  const modeByte = mode === "solo" ? 1 : 0; // 1 = practice (solo), 0 = live public room
  const practice = modeByte === 1;
  const { PublicKey, SystemProgram } = await web3();
  // Checked before the first signature, not at the last step.
  const hash = evidenceHashBytes(evidenceHash);
  if (hash.every((byte) => byte === 0)) throw new Error("The case needs a non-zero evidence hash. Nothing was signed.");
  if (!Number.isFinite(fragilityAtOpen) || fragilityAtOpen < 0 || fragilityAtOpen > 1000) {
    throw new Error("The case needs a fragility score between 0 and 1000. Nothing was signed.");
  }
  const frag = new Uint8Array(2);
  new DataView(frag.buffer).setUint16(0, Math.round(fragilityAtOpen), true);
  const { programId, room, verdict: verdictPda } = await pdas(mint, roomId);
  const sel = selected();
  if (!sel) throw new Error("no wallet in this browser, so nothing was signed");
  if (!sel.canSignDevnet) throw new Error(problem(sel));
  // The account the instructions are built for is the confirmed one: a provider that
  // exposes a different publicKey must not have its address baked into a room or a seat.
  const confirmed = await assertSignableNow(sel);
  const me = new PublicKey(confirmed);
  const say = (t) => { if (onStatus) onStatus(t); };

  const cap = new Uint8Array([2]);
  const modeBuf = new Uint8Array([modeByte]);
  const openIx = {
    keys: [
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: cat(await disc("create_room"), u64(roomId), new PublicKey(mint).toBuffer(), cap, modeBuf, frag, hash),
  };
  const seatIx = {
    keys: [
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: room, isSigner: false, isWritable: true },
    ],
    data: cat(await disc("join_room"), new Uint8Array([0])),
  };
  const startIx = {
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: false },
    ],
    data: await disc("start_room"),
  };
  // A solo room has its one seat the moment it opens, so open, seat and clock go
  // in a single transaction and a single signature. A public room has to wait for
  // the other seat, so its clock starts in its own transaction.
  if (practice) {
    say("sign: open the room, take the seat and start the clock");
    await sendIxs([openIx, seatIx, startIx]);
  } else {
    say("sign: open the room and take a seat");
    await sendIxs([openIx, seatIx]);
    say("sign: start the clock");
    try {
      await sendIx(startIx);
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (!/RoomNotOpen|already in progress|0x1779/i.test(msg)) throw e;
    }
  }

  // The rollup carries the round itself: once both seats are in and the clock runs, the room is
  // delegated, the votes are taken there, and the close and the hand-back happen there too. The
  // record is written on the base layer after the room returns, from the state the rollup wrote.
  const beforeDelegate = await roomOwnerOnBase(mint, roomId);
  let delegated = beforeDelegate === DELEGATION_PROGRAM;
  if (!delegated && beforeDelegate === PROGRAM) {
    try {
      await delegateRoom({ mint, roomId, onStatus: say });
      delegated = true;
    } catch (e) {
      // A second player's page can race the host's here; whichever lands first wins and the
      // round still runs, on the rollup if the delegation landed and on the base layer if not.
      delegated = (await roomOwnerOnBase(mint, roomId)) === DELEGATION_PROGRAM;
      if (!delegated) say(`the room stayed on the base layer: ${(e && e.message) || e}`);
    }
  }

  say("sign: your ruling");
  const v = verdict === "rug" ? 1 : 2;
  const tag = 0;
  const voteIx = {
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: false },
      { pubkey: programId, isSigner: false, isWritable: false },
    ],
    data: cat(await disc("submit_verdict"), new Uint8Array([v]), new Uint8Array([tag])),
  };
  const sig = delegated ? await sendIxs([voteIx], undefined, ER_RPC) : await sendIxs([voteIx]);
  say("your seat is in");

  // The window is 60 seconds and close needs the cluster's own clock past window_end + 5.
  say("waiting for the window to close");
  const soloSnap = await roomSnapshot(mint, roomId);
  const soloEnd = soloSnap && soloSnap.windowEnd ? soloSnap.windowEnd : Math.floor(Date.now() / 1000) + 60;
  await waitForClusterClose(soloEnd, say);

  // Close and write travel together: the program only requires that the close
  // comes first, and inside one transaction it does. Same two instructions, same
  // record, one signature instead of two. The transaction is rebuilt on a retry.
  const { closeSig, recSig } = delegated
    ? await closeOnRollupThenRecord({ room, me, verdictPda, frag, hash, mint, roomId, say })
    : await closeThenRecord(room, me, verdictPda, frag, hash, say);

  return { submitSignature: sig, recordSignature: recSig, closeSignature: closeSig, verdictAddress: verdictPda.toBase58(), evidenceHashWritten: evidenceHash.replace(/^0x/, ""), practice, onRollup: delegated };
}

/* ── the cluster's clock, not this browser's ───────────────────────────────
 * close_room compares the validator's own time against window_end + CLOSE_GRACE (5 s),
 * and refuses with NotClosedYet until that is true. A fixed wait measured with Date.now()
 * is a guess about another machine's clock, and that guess is what failed: a close fired at
 * window_end + 6.5 s of browser time was refused while the cluster still read earlier. So
 * the wait reads the cluster's time, and the close itself is retried if the cluster still
 * disagrees at the moment the transaction lands.
 */
const CLOSE_GRACE_SECONDS = 5;   // CLOSE_GRACE_SECONDS in the program
const CLOSE_MARGIN_SECONDS = 2;  // covers the gap between reading the time and landing the tx

async function chainNowSeconds(conn) {
  try {
    const slot = await conn.getSlot("confirmed");
    const t = await conn.getBlockTime(slot);
    if (typeof t === "number" && t > 0) return t;
  } catch (_) { /* fall through to the local clock rather than blocking the round */ }
  return Math.floor(Date.now() / 1000);
}

async function waitForClusterClose(windowEndSeconds, onStatus, rpc = RPC) {
  const { Connection } = await web3();
  // The close is judged by the clock of the validator that runs it, so the wait has to read that
  // same clock. Reading the base layer's time and sending the close to the rollup is a comparison
  // between two machines: a few seconds of skew fails a round that actually worked.
  const conn = new Connection(rpc, CONN_OPTS);
  const target = windowEndSeconds + CLOSE_GRACE_SECONDS + CLOSE_MARGIN_SECONDS;
  const giveUp = Date.now() + 180_000;
  for (;;) {
    const now = await chainNowSeconds(conn);
    if (now >= target) return now;
    if (Date.now() > giveUp) {
      throw new Error("the cluster clock did not reach the close point within three minutes, so the close was not sent and no record was written. Your ruling is not lost: it is on the room, and the write-the-record control can finish the round without starting a new one.");
    }
    if (onStatus) onStatus(`waiting for the cluster to pass the window: ${Math.max(0, target - now)}s`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// close_room is refused with NotClosedYet (6004 / 0x1774) until the cluster's own clock is past
// window_end + CLOSE_GRACE. The retry is on that refusal, not on a longer guess: send it, and if
// the cluster still reads the window as open, wait two seconds and send it again, three attempts
// in total. Any other error is thrown at once, because retrying it would repeat the same failure.
// Which program owns the room on the base layer right now. While it is the delegation program the
// room lives in the rollup, and votes and the close go there; once it is back to this program the
// base layer holds it again and the record can be written.
export async function roomOwnerOnBase(mint, roomId) {
  const { Connection } = await web3();
  const { room } = await pdas(mint, roomId);
  const c = new Connection(RPC, CONN_OPTS);
  // One read is not a read. On 22 Dec at 19:00:50 a single JSON-RPC error on this call ("failed to
  // get info about account ...") ended the hand-off before anything was signed, so the room stayed
  // on the base layer and the round that followed could never reach the rollup. Three tries, half a
  // second apart, and only a read that still fails is reported as the failure it is.
  let last = null;
  for (let i = 0; i < 3; i++) {
    try {
      const info = await withRetry(() => c.getAccountInfo(room), "account");
      return info ? info.owner.toBase58() : null;
    } catch (e) {
      last = e;
      if (i < 2) await wait(500);
    }
  }
  throw last;
}

// A second seat can be told to leave the close to the host: ?close=host. It then waits for the
// record instead of signing a close of its own, which is what a round between two operators needs:
// the guest signs the join and the ruling, and nothing else.
// The flag has to survive a click: the play flow lives on the home page and the room view is a
// different page, so a guest who arrives with ?close=host keeps it for the whole tab, and a page
// that was never opened with it never sees it.
const CLOSE_KEY = "trutinar.close";
try {
  if (/(^|[?&])close=host(&|$)/.test(String(location.search || ""))) sessionStorage.setItem(CLOSE_KEY, "host");
} catch (e) { /* private mode: the query string still works on this page */ }

function closeIsHostOnly() {
  try {
    if (/(^|[?&])close=host(&|$)/.test(String(location.search || ""))) return true;
    return sessionStorage.getItem(CLOSE_KEY) === "host";
  } catch (e) { return false; }
}

// Wait for the record this page did not write, and report it as the outcome it is.
async function waitForOtherSeatRecord(verdictPda, say) {
  const { Connection } = await web3();
  const c = new Connection(RPC, CONN_OPTS);
  say("the host closes this room and writes the record; waiting for it");
  for (let i = 0; i < 45; i++) {
    const info = await withRetry(() => c.getAccountInfo(verdictPda), "account").catch(() => null);
    if (info) {
      say("the record is on chain, written by the host");
      return { closeSig: null, recSig: null, alreadyWritten: true };
    }
    await wait(2000);
  }
  throw new Error("the host has not written the record yet. Nothing on this page failed: the round is still open on chain, and the record appears here when the host writes it.");
}

/**
 * Hand the room to the rollup: buffer it, move the owner, then CPI the delegation program.
 * Three transactions because the program has three instructions for it, in that order, and the
 * middle one only works on an account that is already zeroed.
 */
export async function delegateRoom({ mint, roomId, onStatus }) {
  const { PublicKey, SystemProgram } = await web3();
  // The connected address is a base58 STRING (connect() stores res.address, which wallets.js
  // produces with toString()). A string in an instruction's key list cannot be compiled into a
  // message, and the wallet throws "_pubkey.equals is not a function" before signing anything.
  // This was the reason no page ever handed a room to the rollup: every other write path converts
  // the address with new PublicKey(...) first, and this one did not. Converted once, here.
  const payer = new PublicKey(await assertSignableNow(selected()));
  const say = (t) => { if (onStatus) onStatus(t); };
  const programId = new PublicKey(PROGRAM);
  const { room } = await pdas(mint, roomId);
  const buffer = PublicKey.findProgramAddressSync([new TextEncoder().encode("buffer"), room.toBuffer()], programId)[0];
  const delegationRecord = PublicKey.findProgramAddressSync([new TextEncoder().encode("delegation"), room.toBuffer()], new PublicKey(DELEGATION_PROGRAM))[0];
  const delegationMetadata = PublicKey.findProgramAddressSync([new TextEncoder().encode("delegation-metadata"), room.toBuffer()], new PublicKey(DELEGATION_PROGRAM))[0];
  const mintBuf = new PublicKey(mint).toBuffer();
  const idBuf = u64(roomId);
  const freq = new Uint8Array(4);
  const validator = new PublicKey(ER_VALIDATOR).toBuffer();

  // All three steps in ONE transaction. Split across three, the room sits zeroed
  // between the buffer copy and the delegation CPI, and the rollup can clone that
  // zeroed state; every write to the room then fails its discriminator check with
  // the rollup's error 3002. One transaction leaves no such window.
  // One read that fails five times ends the whole round, so the step itself is retried too: a
  // delegation that never landed can simply be attempted again, and an attempt whose confirmation
  // was lost is caught by asking the base layer who owns the room before signing anything.
  let lastDelegationError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) {
      say("retry: hand the room to the rollup (attempt " + attempt + " of 3)");
      await wait(1500 * (attempt - 1));
      const ownerNow = await roomOwnerOnBase(mint, roomId).catch(() => null);
      if (ownerNow === DELEGATION_PROGRAM) {
        return { prepare: "already", assign: "already", delegate: "already", room: room.toBase58(), attempts: attempt };
      }
    }
    try {
  say("sign: hand the room to the rollup");
  const delegation = await sendIxs([
    {
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true },
        { pubkey: room, isSigner: false, isWritable: true },
        { pubkey: buffer, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: cat(await disc("prepare_delegate_room"), mintBuf, idBuf),
    },
    {
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true },
        { pubkey: room, isSigner: false, isWritable: true },
        // Writable: the delegation program writes the record through this account, and a
        // read-only pass is refused with 0x7d0 (ConstraintMut on delegation_record). Proven on
        // devnet on 22 Dec: the same three instructions failed read-only and landed writable.
        { pubkey: new PublicKey(DELEGATION_PROGRAM), isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: cat(await disc("assign_delegate_room"), mintBuf, idBuf),
    },
    {
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true },
        { pubkey: room, isSigner: false, isWritable: true },
        { pubkey: buffer, isSigner: false, isWritable: true },
        { pubkey: delegationRecord, isSigner: false, isWritable: true },
        { pubkey: delegationMetadata, isSigner: false, isWritable: true },
        // Writable: the delegation program writes the record through this account, and a
        // read-only pass is refused with 0x7d0 (ConstraintMut on delegation_record). Proven on
        // devnet on 22 Dec: the same three instructions failed read-only and landed writable.
        { pubkey: new PublicKey(DELEGATION_PROGRAM), isSigner: false, isWritable: true },
        { pubkey: programId, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: cat(await disc("delegate_room"), mintBuf, idBuf, freq, validator),
    },
  ]);
  const prepare = delegation;
  const assign = delegation;
  const delegate = delegation;
  return { prepare, assign, delegate, room: room.toBase58(), attempts: attempt };
    } catch (e) {
      lastDelegationError = e;
      const text = String((e && e.message) || e) + " " + String((e && e.logs) || "");
      // A refusal the program itself made can still be worth one more attempt: 0x7d0 ConstraintMut
      // on the delegation record has landed on an identical second attempt tonight. Anything else
      // that is not load or a stale blockhash is a real answer and is reported at once.
      const worthRetrying = /429|Too Many Requests|failed to get info|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|502|503|504|blockhash not found|timed out|0x7d0|ConstraintMut/i.test(text);
      if (!worthRetrying || attempt === 3) throw e;
    }
  }
  throw lastDelegationError;
}

/**
 * Write the record for a room that is already closed and back on the base layer.
 *
 * This is the way out of a dead end that cost a round on 21 Dec: the close landed, the hand-back
 * landed, and record_result did not, which left the room in CLOSING with its rulings on it and no
 * record. The only control on the page then was "join the round again", which refuses because the
 * room is already closed. Nothing here starts a round: it reads the room's own state and writes the
 * record the program allows from that state, and it is safe to press again, because a record that
 * already exists is reported rather than written twice.
 */
export async function writeRecordOnly({ mint, roomId, onStatus }) {
  const { Connection, PublicKey, SystemProgram } = await web3();
  const say = (t) => { if (onStatus) onStatus(t); };
  const sel = selected();
  if (!sel) throw new Error("no wallet in this browser, so nothing can be signed");
  if (!sel.canSignDevnet) throw new Error(problem(sel));
  const me = new PublicKey(await assertSignableNow(sel));
  const { room, verdict: verdictPda } = await pdas(mint, roomId);
  const conn = new Connection(RPC, CONN_OPTS);

  const already = await withRetry(() => conn.getAccountInfo(verdictPda), "account").catch(() => null);
  if (already) return { alreadyWritten: true, recSig: null, verdictAddress: verdictPda.toBase58(), room: room.toBase58() };

  const info = await withRetry(() => conn.getAccountInfo(room), "account");
  if (!info) throw new Error("the room is not on the base layer, so there is no state to write a record from");
  if (info.owner.toBase58() !== PROGRAM) throw new Error("the room is still owned by " + info.owner.toBase58() + ", so the hand-back has not landed yet. Press this again in a moment.");
  const d = info.data;
  const state = d[82];
  if (state < 2) throw new Error("this room is not closed yet (state " + state + "), so a record cannot be written from it. Nothing was signed.");

  const frag = d.subarray(443, 445);
  const hash = d.subarray(445, 477);
  say("sign: write the record from the room's own state");
  const recSig = await sendIxs([{
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: verdictPda, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: cat(await disc("record_result"), frag, hash),
  }]);
  return { alreadyWritten: false, recSig, verdictAddress: verdictPda.toBase58(), room: room.toBase58() };
}

/**
 * Which layer owns the room right now: "rollup" while the delegation program owns it on the base
 * layer, "base" once it has been handed back. Both pages read this, so the two screens cannot
 * disagree about the layer in the same round.
 */
export async function layerOf(mint, roomId) {
  try {
    const owner = await roomOwnerOnBase(mint, roomId);
    if (!owner) return null;
    return owner === DELEGATION_PROGRAM ? "rollup" : "base";
  } catch (_) {
    return null;
  }
}

/** Close the room on the rollup, hand it back, and write the record on the base layer. */
async function closeOnRollupThenRecord({ room, me, verdictPda, frag, hash, mint, roomId, say }) {
  // The guest seat signs the join and the ruling only, when the page is opened with ?close=host.
  if (closeIsHostOnly()) return waitForOtherSeatRecord(verdictPda, say);
  const { Connection, PublicKey, SystemProgram } = await web3();
  const conn = new Connection(RPC, CONN_OPTS);

  // Two players' pages reach this step at the same time. Whichever lands first closes, hands the
  // room back and writes the record; the other one must not report a failure for a round that
  // worked, so the state of the room decides what is left to do, not the order of the clicks.
  const before = await withRetry(() => conn.getAccountInfo(room), "account");
  const owner = before ? before.owner.toBase58() : null;
  if (owner === PROGRAM) {
    const already = await withRetry(() => conn.getAccountInfo(verdictPda), "account").catch(() => null);
    if (already) {
      say("this round was already closed and recorded by the other seat, so there is nothing to sign");
      return { closeSig: null, undelegateSig: null, recSig: null, alreadyWritten: true };
    }
    say("the room is already back on the base layer, so only the record is left");
    const recOnly = await sendIxs([{
      keys: [
        { pubkey: room, isSigner: false, isWritable: true },
        { pubkey: verdictPda, isSigner: false, isWritable: true },
        { pubkey: me, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: cat(await disc("record_result"), frag, hash),
    }]);
    return { closeSig: null, undelegateSig: null, recSig: recOnly, alreadyWritten: false };
  }

  let closeSig = null;
  try {
    closeSig = await closeWithRetry(async () => ({
      keys: [
        { pubkey: room, isSigner: false, isWritable: true },
        { pubkey: me, isSigner: true, isWritable: false },
      ],
      data: await disc("close_room"),
    }), say, ER_RPC);
  } catch (e) {
    // The other seat closed it a moment ago. That is the outcome we wanted.
    const text = `${(e && e.message) || e} ${(e && e.logs) || ""}`;
    if (!/RoomNotLive|0x1773|\b6003\b/.test(text)) throw e;
    say("the other seat already closed this room on the rollup");
  }

  say("sign: commit the room and hand it back to the base layer");
  const undelegateSig = await sendIxs([{
    keys: [
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(MAGIC_CONTEXT), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(MAGIC_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: await disc("undelegate_room"),
  }], undefined, ER_RPC);

  say("waiting for the room to come back to the base layer");
  let back = false;
  for (let i = 0; i < 40; i++) {
    const info = await withRetry(() => conn.getAccountInfo(room), "account");
    if (info && info.owner.toBase58() === PROGRAM) { back = true; break; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (!back) throw new Error("the rollup took the close, but the room has not come back to the base layer yet, so the record was not written");

  const already = await withRetry(() => conn.getAccountInfo(verdictPda), "account").catch(() => null);
  if (already) {
    say("the record for this round is already on chain, so it is not written twice");
    return { closeSig, undelegateSig, recSig: null, alreadyWritten: true };
  }

  say("sign: write the record on the base layer");
  const recSig = await sendIxs([{
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: verdictPda, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: cat(await disc("record_result"), frag, hash),
  }]);
  return { closeSig, undelegateSig, recSig, alreadyWritten: false };
}

/**
 * Reclaim a room that was handed to the rollup and never filled. If the delegation program still
 * owns it, the room is asked back first; then the account is closed and its rent returns to the
 * host. This is the only path that undoes a hand-off without a round, and it exists because an
 * empty delegated room would otherwise hold its rent for ever.
 */
export async function reclaimOpenRoom({ mint, roomId, onStatus }) {
  const { PublicKey } = await web3();
  const say = (t) => { if (onStatus) onStatus(t); };
  const sel = selected();
  if (!sel) throw new Error("no wallet in this browser, so nothing was signed");
  if (!sel.canSignDevnet) throw new Error(problem(sel));
  const me = new PublicKey(await assertSignableNow(sel));
  const { room } = await pdas(mint, roomId);
  let owner = await roomOwnerOnBase(mint, roomId);
  if (!owner) throw new Error("that room does not exist on devnet, so there is nothing to reclaim");
  if (owner === DELEGATION_PROGRAM) {
    say("sign: ask the rollup to hand the empty room back");
    await sendIxs([{
      keys: [
        { pubkey: me, isSigner: true, isWritable: true },
        { pubkey: room, isSigner: false, isWritable: true },
        { pubkey: new PublicKey(MAGIC_CONTEXT), isSigner: false, isWritable: true },
        { pubkey: new PublicKey(MAGIC_PROGRAM), isSigner: false, isWritable: false },
      ],
      data: await disc("undelegate_room"),
    }], undefined, ER_RPC);
    say("waiting for the room to come back to the base layer");
    for (let i = 0; i < 40; i++) {
      owner = await roomOwnerOnBase(mint, roomId);
      if (owner === PROGRAM) break;
      await wait(1500);
    }
    if (owner !== PROGRAM) {
      throw new Error("the room was not handed back yet, so nothing was closed. Nothing is lost: run this again in a moment.");
    }
  }
  say("sign: close the empty room and take its rent back");
  const sig = await sendIxs([{
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: true },
    ],
    data: await disc("reclaim_open_room"),
  }]);
  say("room closed, rent returned to the host");
  return { signature: sig, room: room.toBase58() };
}

/** Wait until the rollup serves the room account, or throw saying it never did. */
async function waitForRollupAccount(mint, roomId, mark, budgetMs = 45_000) {
  const { Connection } = await web3();
  const { room } = await pdas(mint, roomId);
  const c = new Connection(ER_RPC, CONN_OPTS);
  const giveUp = Date.now() + budgetMs;
  for (;;) {
    try {
      const info = await withRetry(() => c.getAccountInfo(room), "account");
      if (info) return info;
    } catch (_) { /* the rollup not answering yet is the same as not holding the room yet */ }
    if (Date.now() > giveUp) {
      throw new Error("the rollup is not serving this room yet, so the second seat was not sent. Nothing was signed and nothing was charged; try again in a moment.");
    }
    if (mark) mark("seat: waiting for the rollup to serve the room");
    await wait(1500);
  }
}

/**
 * Send the second seat's join to the rollup, retrying while the rollup reports it does not know the
 * room. Only that case is retried: any other failure is a real answer and is thrown.
 */
async function sendJoinOnRollup(seatIx, mint, roomId, mark, say, attempts = 4) {
  let last = null;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await sendIxs([seatIx], mark, ER_RPC);
    } catch (e) {
      const text = `${(e && e.message) || e} ${(e && e.logs) || ""}`;
      const unknownRoom = /could not find account|AccountNotFound|account does not exist|InvalidAccountData/i.test(text);
      if (!unknownRoom) throw e;
      last = e;
      if (i < attempts) {
        if (say) say("the rollup did not have the room yet, trying the second seat again");
        await waitForRollupAccount(mint, roomId, mark, 20_000);
      }
    }
  }
  throw new Error(`the second seat could not be taken: the rollup did not have the room after ${attempts} attempts (${(last && last.message) || "no detail"}). Nothing was written.`);
}

async function closeWithRetry(buildCloseIx, onStatus, rpc = RPC) {
  // Ten attempts five seconds apart, so a close is still sent after a minute of disagreement
  // between the clock the wait read and the clock the validator applies. A retry here is safe:
  // the room is closed once and a second close is refused rather than closing anything twice.
  const attempts = 10;
  const pauseMs = 5000;
  let last = null;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await sendIxs([await buildCloseIx()], undefined, rpc);
    } catch (e) {
      const text = `${(e && e.message) || e} ${(e && e.logs) || ""}`;
      if (!/NotClosedYet|0x1774|\b6004\b/.test(text)) throw e;
      last = e;
      if (i < attempts) {
        if (onStatus) onStatus(`the cluster still reads the window as open, trying again in ${pauseMs / 1000}s (attempt ${i + 1} of ${attempts})`);
        await new Promise((r) => setTimeout(r, pauseMs));
      }
    }
  }
  throw new Error(`this round could not be closed: the cluster still reads the window as open after ${attempts} attempts, so no record was written (${(last && last.message) || "no detail"})`);
}

// Close, then write. Two separate transactions on purpose: a close that has to be retried must not
// re-send a record, and a record is only sent once the close has landed. If a verdict account is
// already there, the record exists and nothing is sent again.
async function closeThenRecord(room, me, verdictPda, frag, hash, say) {
  // The guest seat signs the join and the ruling only, when the page is opened with ?close=host.
  if (closeIsHostOnly()) return waitForOtherSeatRecord(verdictPda, say);
  const closeSig = await closeWithRetry(async () => ({
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: false },
    ],
    data: await disc("close_room"),
  }), say);

  const { Connection, SystemProgram } = await web3();
  const conn = new Connection(RPC, CONN_OPTS);
  const already = await withRetry(() => conn.getAccountInfo(verdictPda), "account").catch(() => null);
  if (already) {
    say("the record for this round is already on chain, so it is not written twice");
    return { closeSig, recSig: null, alreadyWritten: true };
  }

  say("sign: write the record");
  const recSig = await sendIxs([{
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: verdictPda, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: cat(await disc("record_result"), frag, hash),
  }]);
  return { closeSig, recSig, alreadyWritten: false };
}

/* ── the scheduled public round ────────────────────────────────────────────
 * A public record needs two seats, so a public round is a room two strangers can
 * both find: the room id is the hour, the case is the hour, and the first wallet
 * to arrive takes a seat without starting the clock, so the second one can join.
 * Whoever completes the seats starts it. Nothing here changes the solo path: this
 * is a separate entry point and the old one is untouched.
 */
export async function roomSnapshot(mint, roomId) {
  const { Connection, PublicKey } = await web3();
  const { room } = await pdas(mint, roomId);
  // Follow the owner. While the delegation program owns the room the base-layer account is not the
  // room: it is the zeroed shell left behind by the hand-off, and the live copy is on the rollup.
  // Reading the base account of a delegated room is what made every rollup write fail with 0xbba.
  const owner = await roomOwnerOnBase(mint, roomId);
  const c = new Connection(owner === DELEGATION_PROGRAM ? ER_RPC : RPC, CONN_OPTS);
  // One read is not a read: the rollup proxy in front of this route answers 401 or 429 under load
  // (seen on 21 Dec, mid-round), and a thrown read there used to end a player's round with "the
  // round did not go through" when the room was perfectly joinable a second later. Four tries,
  // 400 ms apart, on the same read; a read that still fails is reported as the failure it is.
  let info = null;
  let lastErr = null;
  for (let i = 0; i < 4; i++) {
    try { info = await withRetry(() => c.getAccountInfo(room), "account"); lastErr = null; } catch (e) { lastErr = e; info = null; }
    if (info) break;
    if (i === 3) break;
    if (!lastErr && owner !== DELEGATION_PROGRAM) break;
    // The rollup can also take a moment to hold the clone after the hand-off.
    await wait(400);
  }
  if (lastErr && !info) throw lastErr;
  if (!info) return null;
  const b = info.data.subarray(8);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const seats = [];
  for (let i = 0; i < 8; i++) {
    const o = 99 + i * 42;
    const p = new PublicKey(b.subarray(o, o + 32)).toBase58();
    if (!p.startsWith("1111")) seats.push({ player: p, verdict: b[o + 32] });
  }
  return {
    room: room.toBase58(),
    mode: b[72],
    seatCap: b[73],
    state: b[74],
    // The room's own clock, not the client's reading of its id: opened_at is written by
    // create_room, and the window the program enforces starts and ends from there.
    openedAt: Number(dv.getBigInt64(75, true)),
    windowStart: Number(dv.getBigInt64(83, true)),
    windowEnd: Number(dv.getBigInt64(91, true)),
    seats,
  };
}

export async function runPublicRound({ mint, roomId, verdict, fragilityAtOpen, evidenceHash, onStatus, onWaiting, signal }) {
  const { PublicKey, SystemProgram } = await web3();
  const say = (t) => { if (onStatus) onStatus(t); };
  // Millisecond marks, text only: no network call, no signature request. They go to the status
  // area and to the console, so a player can screenshot one line and the seconds are measured
  // rather than inferred from the chain afterwards.
  const roundStart = Date.now();
  const mark = (what) => {
    const line = `round +${String(Date.now() - roundStart).padStart(6, " ")} ms · ${what}`;
    console.log(line);
    say(line);
  };
  const hash = evidenceHashBytes(evidenceHash);
  if (hash.every((b) => b === 0)) throw new Error("The case needs a non-zero evidence hash. Nothing was signed.");
  if (!Number.isFinite(fragilityAtOpen) || fragilityAtOpen < 0 || fragilityAtOpen > 1000) throw new Error("The case needs a fragility score between 0 and 1000. Nothing was signed.");
  const frag = new Uint8Array(2);
  new DataView(frag.buffer).setUint16(0, Math.round(fragilityAtOpen), true);
  const { programId, room, verdict: verdictPda } = await pdas(mint, roomId);
  const sel = selected();
  if (!sel) throw new Error("no wallet in this browser, so nothing was signed");
  if (!sel.canSignDevnet) throw new Error(problem(sel));
  // The account the instructions are built for is the confirmed one: a provider that
  // exposes a different publicKey must not have its address baked into a room or a seat.
  mark("wallet: asking for its public key");
  const confirmed = await assertSignableNow(sel);
  mark("wallet: public key received");
  const me = new PublicKey(confirmed);
  const cap = new Uint8Array([2]);
  const openIx = {
    keys: [
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: cat(await disc("create_room"), u64(roomId), new PublicKey(mint).toBuffer(), cap, new Uint8Array([0]), frag, hash),
  };
  const seatIx = {
    keys: [
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: room, isSigner: false, isWritable: true },
    ],
    data: cat(await disc("join_room"), new Uint8Array([0])),
  };
  const startIx = {
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: false },
    ],
    data: await disc("start_room"),
  };

  let snap = await roomSnapshot(mint, roomId);
  if (snap && snap.state >= 2) throw new Error("this round is already closed, so there is nothing to join");
  const openedHere = !snap;
  if (!snap) {
    say("sign: open the round room and take the first seat");
    mark("open: sending create_room + join_room");
    await sendIxs([openIx, seatIx], mark);
    mark("open: create_room + join_room confirmed");
  } else if (!snap.seats.some((x) => x.player === me.toBase58())) {
    if (snap.state !== 0) throw new Error("this round already started, so the second seat is closed");
    // The host hands the room to the rollup before this seat exists, because the sixty-second
    // window starts inside this very join_room. Only the host delegates: two wallets racing the
    // same hand-off bought nothing but a second signature prompt. This seat waits for it, and if
    // it never lands it joins on the base layer and the round runs there, as it does today.
    if ((await roomOwnerOnBase(mint, roomId)) !== DELEGATION_PROGRAM) {
      mark("seat: waiting for the host to hand the room to the rollup");
      const until = Date.now() + HOST_DELEGATE_WAIT_MS;
      while (Date.now() < until) {
        if (signal && signal.aborted) break;
        if ((await roomOwnerOnBase(mint, roomId)) === DELEGATION_PROGRAM) break;
        await wait(700);
      }
      if ((await roomOwnerOnBase(mint, roomId)) !== DELEGATION_PROGRAM) {
        say("the host has not handed the room to the rollup, so this seat joins on the base layer and the round runs there");
      }
    }
    const onRollupNow = (await roomOwnerOnBase(mint, roomId)) === DELEGATION_PROGRAM;
    say(onRollupNow ? "sign: take the second seat on the rollup" : "sign: take the second seat");
    mark(onRollupNow ? "seat: sending join_room to the rollup" : "seat: sending join_room");
    if (onRollupNow) {
      // The delegation can confirm on the base layer before the rollup is serving the clone. A join
      // sent into that gap fails as an account that does not exist, and it would lose the round for
      // both players, so wait for the rollup to hold the room and retry the join if it is still not
      // there when the transaction lands.
      await waitForRollupAccount(mint, roomId, mark);
      await sendJoinOnRollup(seatIx, mint, roomId, mark, say);
    } else {
      await sendIxs([seatIx], mark, RPC);
    }
    mark("seat: join_room confirmed");
  }

  // A draw, recorded by the wallet that opened the room: a commitment hash of the room and a
  // nonce, written before the window opens, so the room's hash is fixed before any vote. It is
  // not randomness and nothing in the copy calls it that. If it fails, the round carries on and
  // the record says the case was not drawn.
  let drawn = false;
  // A draw is only worth writing before the window opens: it is the proof that the case hash was
  // fixed before any vote. Once the second seat has filled, the room has started and the commitment
  // would prove nothing it was meant to prove, while still costing a blockhash fetch and a signature
  // request on the path to the ruling. Nothing the record carries changes: the record commits the
  // fragility score and the evidence hash, not the draw.
  // A read that fails is not a room that has not started: an unknown state never attempts a draw.
  const beforeDraw = openedHere ? await roomSnapshot(mint, roomId).catch(() => null) : null;
  if (openedHere && !beforeDraw) {
    mark("draw: skipped, the room state could not be read");
  } else if (openedHere && beforeDraw.state >= 1) {
    mark("draw: skipped, the room started before the draw could be written");
  } else if (openedHere) {
    try {
      const drawPda = PublicKey.findProgramAddressSync([new TextEncoder().encode("draw"), room.toBuffer()], programId)[0];
      const rnd = new Uint8Array(8);
      crypto.getRandomValues(rnd);
      let nonce = 0n;
      for (const b of rnd) nonce = (nonce << 8n) | BigInt(b);
      nonce &= (1n << 63n) - 1n;
      if (nonce === 0n) nonce = 1n;
      const nb = new Uint8Array(8);
      new DataView(nb.buffer).setBigUint64(0, nonce, true);
      mark("draw: sending draw_case");
      await sendIxs([{
        keys: [
          { pubkey: room, isSigner: false, isWritable: true },
          { pubkey: drawPda, isSigner: false, isWritable: true },
          { pubkey: me, isSigner: true, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: cat(await disc("draw_case"), nb),
      }], mark);
      drawn = true;
      mark("draw: committed");
      say("case hash committed before the window opens");
    } catch (e) {
      say("the case hash was not committed; the round continues without it");
    }
  }

  // The host hands the room to the rollup here, before a second seat exists and therefore before
  // the sixty-second window opens. Signed after the window opened, this transaction was the thing
  // a slow wallet approval spent the round on: the clock was already running while the delegation
  // confirmed. Failure is not fatal: the round then runs on the base layer, and the result says so.
  if (openedHere) {
    try {
      await delegateRoom({ mint, roomId, onStatus: say });
      mark("delegate: the room belongs to the rollup before any second seat");
    } catch (e) {
      const owner = await roomOwnerOnBase(mint, roomId);
      if (owner !== DELEGATION_PROGRAM) say(`the room stayed on the base layer: ${(e && e.message) || e}`);
    }
  }

  // Wait for the room to be full, or for someone else to start it.
  // The room belongs to the hour, so the honest deadline is the end of that hour: a
  // second player arriving at any point in it can still fill the seat.
  // The room belongs to the hour, so the honest deadline is the end of that hour. It is
  // checked against this browser's clock, which can drift; the cluster has the last word,
  // and start_room's RoomNotOpen above is what reports a room that ran past its hour.
  // The deadline is the room's, not the client's guess from its id. opened_at is the timestamp
  // create_room wrote, so the hour this room belongs to comes from the account itself: a room
  // opened at 12:59 keeps the same hour boundary as one opened at 12:01, and a room id that is
  // not an hour bucket (a solo round's id is a clock reading) no longer produces a deadline in
  // the wrong century. A room that cannot be read falls back to the id, which is what the page
  // opens public rooms with.
  let deadline = (Number(roomId) + 1) * 3600_000 + 5000;
  try {
    const opened = await roomSnapshot(mint, roomId);
    if (opened && opened.openedAt > 0) deadline = (Math.floor(opened.openedAt / 3600) + 1) * 3600_000 + 5000;
  } catch (e) { /* keep the id-based fallback */ }
  let started = false;
  while (!started) {
    if (signal && signal.aborted) { const e = new Error("left the round before it started"); e.code = "LEFT"; throw e; }
    if (Date.now() > deadline) throw new Error("no second seat arrived, so the round never started");
    // 1.2 s. The room's sixty-second window opens inside the second join_room, and the ruling popup
    // cannot appear until this loop notices the second seat, so this cannot be slow; but each pass
    // is two reads against public endpoints from the player's own IP, for up to an hour, and 400 ms
    // meant about five requests a second. 1.2 s costs at most a second of the window and cuts the
    // reads by two thirds.
    await wait(1200);
    snap = await roomSnapshot(mint, roomId);
    if (!snap) throw new Error("the room disappeared");
    if (snap.state >= 1) { started = true; break; }
    if (snap.seats.length >= snap.seatCap) {
      say("sign: start the clock");
      // Both seats may press this at once. If the other one won, the room is already
      // started and that is the outcome we wanted, so it is not an error.
      const startRpc = (await roomOwnerOnBase(mint, roomId)) === DELEGATION_PROGRAM ? ER_RPC : RPC;
      try { await sendIxs([startIx], undefined, startRpc); } catch (e) {
        const after = await roomSnapshot(mint, roomId);
        if (!after || after.state < 1) {
          // A room belongs to its hour: start_room is refused with RoomNotOpen (6009 / 0x1779)
          // once the cluster's clock leaves that hour. Saying so is the difference between a
          // button that does nothing and a player who knows to come back for the next hour.
          const text = `${(e && e.message) || e} ${(e && e.logs) || ""}`;
          if (/RoomNotOpen|0x1779|\b6009\b/.test(text)) {
            const thisHour = new Date(Number(roomId) * 1000);
            const nextHour = new Date((Number(roomId) + 1) * 1000);
            const fmt = (d) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
            throw new Error(`the hour turned over before this room could start. Room ${roomId} belongs to the ${fmt(thisHour)} round, and a room can only start inside its own hour, so this one cannot be started now. Nothing was written and nothing was charged. The next public round opens at ${fmt(nextHour)}.`);
          }
          throw e;
        }
      }
      started = true;
      break;
    }
    if (onWaiting) onWaiting({ seats: snap.seats.length, cap: snap.seatCap, room: snap.room, roomId: String(roomId) });
  }

  mark("room: started, the ruling is next");

  // Both players' pages reach this point, so both route the same way: if the room is (or becomes)
  // delegated, the ruling and the close happen on the rollup and the record is written on the base
  // layer after it comes back. A room that could not be delegated still runs, on the base layer.
  // The hand-off has already happened, by the host, before the clock started. Nothing is signed
  // here: this only reads which layer owns the room, and the vote and the close follow it.
  let delegated = (await roomOwnerOnBase(mint, roomId)) === DELEGATION_PROGRAM;

  say("sign: your ruling");
  const v = verdict === "rug" ? 1 : 2;
  mark("ruling: sending submit_verdict");
  const voteIx = {
    keys: [
      { pubkey: room, isSigner: false, isWritable: true },
      { pubkey: me, isSigner: true, isWritable: false },
      { pubkey: programId, isSigner: false, isWritable: false },
    ],
    data: cat(await disc("submit_verdict"), new Uint8Array([v]), new Uint8Array([0])),
  };
  const sig = delegated ? await sendIxs([voteIx], mark, ER_RPC) : await sendIxs([voteIx], mark);
  mark("ruling: confirmed");
  say("your seat is in");

  snap = await roomSnapshot(mint, roomId);
  const windowEnd = snap && snap.windowEnd ? snap.windowEnd : Math.floor(Date.now() / 1000) + 60;
  say("waiting for the window to close");
  await waitForClusterClose(windowEnd, say, delegated ? ER_RPC : RPC);

  const { closeSig, recSig } = delegated
    ? await closeOnRollupThenRecord({ room, me, verdictPda, frag, hash, mint, roomId, say })
    : await closeThenRecord(room, me, verdictPda, frag, hash, say);

  return { submitSignature: sig, recordSignature: recSig, closeSignature: closeSig, verdictAddress: verdictPda.toBase58(), evidenceHashWritten: evidenceHash.replace(/^0x/, ""), practice: false, publicRound: true, drawn, onRollup: delegated };
}
