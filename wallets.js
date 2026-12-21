// Which wallets this page can actually ask for a devnet signature, and why not
// when the answer is no.
//
// Two kinds of wallet exist in a browser. The old injected ones put an object on
// window (phantom, solflare, backpack, solana) and take a web3.js Transaction.
// The newer ones follow the Solana Wallet Standard: they register themselves
// through an event on window and declare, in their own words, which chains and
// which signing features they support. MetaMask is one of those, and on the
// stable build it declares Solana mainnet only: devnet lives in MetaMask Flask.
// Asking a mainnet-only wallet to sign a devnet transaction does not produce a
// record, it produces a simulation failure inside the wallet, so the page has to
// know before the round starts, not after the ruling.
//
// Nothing here guesses a capability. A wallet is usable on devnet only when it
// says so, either by declaring the devnet chain in its Wallet Standard accounts
// or by being one of the injected wallets whose devnet path is already proven.

export const DEVNET_CHAIN = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
export const MAINNET_CHAIN = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const TESTNET_CHAIN = "solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z";

const win = () => (typeof window === "undefined" ? null : window);

// The injected wallets whose devnet signing already works on this site. Their
// names come from the objects they put on window, not from a guess.
function legacyWallets() {
  const w = win();
  if (!w) return [];
  const out = [];
  const add = (provider, name) => {
    if (!provider || out.some((x) => x.provider === provider)) return;
    out.push({ kind: "legacy", name, provider, chains: null });
  };
  if (w.phantom && w.phantom.solana && w.phantom.solana.isPhantom) add(w.phantom.solana, "Phantom");
  if (w.solflare && w.solflare.isSolflare) add(w.solflare, "Solflare");
  if (w.backpack) add(w.backpack, "Backpack");
  if (w.okxwallet && w.okxwallet.solana) add(w.okxwallet.solana, "OKX Wallet");
  if (w.solana) add(w.solana, w.solana.isMetaMask ? "MetaMask" : w.solana.name || "this wallet");
  return out;
}

// Wallet Standard discovery, hand rolled against the published protocol: a
// wallet dispatches "wallet-standard:register-wallet" with a callback, and an
// app dispatches "wallet-standard:app-ready" with {register, unregister} so a
// wallet that loaded first can register too. No dependency, no third party code.
const standardWallets = [];
let listening = false;
let appReady = null;

function startStandardDiscovery() {
  const w = win();
  if (!w || listening || typeof w.addEventListener !== "function") return;
  listening = true;
  const register = (...wallets) => {
    for (const wallet of wallets) {
      if (!wallet || !wallet.name) continue;
      if (!standardWallets.some((x) => x.wallet === wallet)) standardWallets.push({ kind: "standard", name: wallet.name, wallet });
    }
    return () => {};
  };
  const api = { register, unregister: () => {} };
  w.addEventListener("wallet-standard:register-wallet", (event) => {
    try { event.detail(api); } catch (e) { /* a broken wallet must not break the page */ }
  });
  appReady = () => {
    try { w.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api })); } catch (e) { /* no CustomEvent here */ }
  };
  appReady();
}

function standardChains(wallet) {
  const chains = new Set();
  for (const account of wallet.accounts || []) for (const c of account.chains || []) chains.add(c);
  for (const c of wallet.chains || []) chains.add(c);
  return [...chains];
}

function standardSignFeature(wallet) {
  const f = wallet.features || {};
  if (f["solana:signAndSendTransaction"]) return "solana:signAndSendTransaction";
  if (f["solana:signTransaction"]) return "solana:signTransaction";
  return null;
}

function standardAccount(wallet) {
  const accounts = wallet.accounts || [];
  return accounts.find((a) => (a.chains || []).includes(DEVNET_CHAIN)) || accounts[0] || null;
}

/**
 * Every wallet this page can see, with a plain answer for each: can it sign a
 * devnet transaction, and if not, what is the reason in the wallet's own terms.
 */
export function discover() {
  startStandardDiscovery();
  // A wallet that became ready after this page started listening registers when it
  // hears app-ready, so the handshake is repeated on each look. It is idempotent.
  if (appReady) appReady();
  const out = legacyWallets().map((x) => {
    const p = x.provider;
    if (p.isMetaMask || /^metamask$/i.test(x.name)) {
      return {
        ...x,
        canSignDevnet: false,
        why:
          "MetaMask signs Solana mainnet only. Devnet is available in MetaMask Flask, not in the normal MetaMask build, so this wallet cannot sign a devnet record.",
      };
    }
    const canSign = typeof p.signTransaction === "function";
    return {
      ...x,
      canSignDevnet: canSign,
      why: canSign ? null : `${x.name} did not offer a signTransaction method, so it cannot sign a record here.`,
    };
  });
  for (const x of standardWallets) {
    const chains = standardChains(x.wallet);
    const feature = standardSignFeature(x.wallet);
    const account = standardAccount(x.wallet);
    const devnet = chains.includes(DEVNET_CHAIN);
    let why = null;
    if (!feature) why = `${x.name} does not offer a Solana signing feature to this page.`;
    else if (!account) why = `${x.name} did not give this page an account, so there is nothing to sign with.`;
    else if (!devnet) {
      const only = chains.filter((c) => c.startsWith("solana:"));
      why =
        only.includes(MAINNET_CHAIN) && only.length === 1
          ? `${x.name} signs Solana mainnet only. Devnet is available in MetaMask Flask, not in the normal MetaMask build, so this wallet cannot sign a devnet record.`
          : `${x.name} did not declare the Solana devnet chain (it declared ${only.length ? only.join(", ") : "no Solana chain"}), so it cannot sign a devnet record.`;
    }
    out.push({ ...x, chains, feature, account, canSignDevnet: !why, why });
  }
  return out;
}

/** The wallet to use: a devnet-capable one if any exists, otherwise the first, so the page can say why not. */
export function pick() {
  const all = discover();
  return all.find((x) => x.canSignDevnet) || all[0] || null;
}

/**
 * Which chain the wallet is actually on, asked of the wallet itself. A Wallet
 * Standard wallet answers this by declaring its chains; an injected one may
 * answer a genesis hash request. The Solana chain id in the Wallet Standard is
 * the genesis hash, so the two answers are directly comparable. This is the
 * check that catches a wallet that supports devnet but is sitting on mainnet:
 * the transaction is a devnet transaction, so its simulation fails there.
 */
export async function networkCheck(sel, timeoutMs = 4000) {
  if (!sel) return null;
  if (sel.kind === "standard") {
    const chains = sel.chains || [];
    const devnet = chains.includes(DEVNET_CHAIN);
    return { devnet, genesis: devnet ? DEVNET_CHAIN : chains.filter((c) => c.startsWith("solana:"))[0] || null, asked: false };
  }
  const p = sel.provider;
  if (!p || typeof p.request !== "function") return null;
  try {
    const genesis = await Promise.race([
      Promise.resolve(p.request({ method: "getGenesisHash" })),
      new Promise((_, rej) => setTimeout(() => rej(new Error("no answer in time")), timeoutMs)),
    ]);
    const g = String(genesis || "");
    if (!g) return null;
    // An injected wallet answers getGenesisHash with the bare base58 hash, while the
    // Wallet Standard chain id is the same hash behind a "solana:" prefix. Compare the
    // hashes, not the strings, or every real injected wallet looks like another chain.
    const bare = (v) => String(v || "").replace(/^solana:/, "");
    return { devnet: bare(g) === bare(DEVNET_CHAIN), genesis: g, asked: true };
  } catch (e) {
    return null;
  }
}

/** The sentence for a wallet that answered with a chain that is not devnet. */
export function networkProblem(sel, check) {
  if (!check || check.devnet) return null;
  const g = check.genesis ? String(check.genesis) : "";
  const name = sel ? sel.name : "this wallet";
  const which = g === MAINNET_CHAIN ? "Solana mainnet" : g === TESTNET_CHAIN ? "Solana testnet" : `another Solana chain (${g.slice(0, 8)}…)`;
  return `${name} is on ${which}, not devnet, and this record is a devnet transaction, so the wallet would fail to simulate it. Switch ${name} to devnet, then start the round.`;
}

/** The sentence the page shows before a round when no wallet here can write a devnet record. */
export function problem(sel) {
  if (!sel) return "No wallet in this browser, so no record can be written from this page.";
  return sel.why || `${sel.name} cannot sign a devnet record from this page.`;
}

export async function connect(sel) {
  if (!sel) throw new Error("no wallet in this browser");
  if (sel.kind === "standard") {
    const feature = sel.wallet.features["standard:connect"];
    if (!feature) throw new Error(`${sel.name} did not offer a connect feature, so nothing was signed.`);
    const res = await feature.connect();
    const accounts = (res && res.accounts) || sel.wallet.accounts || [];
    const account = accounts.find((a) => (a.chains || []).includes(DEVNET_CHAIN)) || accounts[0] || null;
    if (!account) throw new Error(`${sel.name} connected but gave this page no account, so nothing was signed.`);
    return { address: account.address, account };
  }
  const res = await sel.provider.connect();
  const address = res && res.publicKey ? res.publicKey.toString() : sel.provider.publicKey.toString();
  return { address, account: null };
}

export function address(sel) {
  if (!sel) return null;
  if (sel.kind === "standard") {
    const account = standardAccount(sel.wallet);
    return account ? account.address : null;
  }
  return sel.provider.publicKey ? sel.provider.publicKey.toString() : null;
}

/**
 * Hand the wallet the exact bytes to sign. A Wallet Standard wallet is given the
 * serialized transaction and the devnet chain it must sign for; an injected one
 * is given the Transaction object it has always taken.
 */
export async function signSerialized(sel, bytes) {
  const feature = sel.wallet.features[sel.feature];
  const account = standardAccount(sel.wallet);
  if (!feature || !account) throw new Error(`${sel.name} no longer offers a signing account, so nothing was signed.`);
  const inputs = [{ transaction: bytes, account, chain: DEVNET_CHAIN }];
  if (sel.feature === "solana:signAndSendTransaction") {
    const out = await feature.signAndSendTransaction(...inputs);
    const sig = out && out[0] && out[0].signature;
    if (!sig) throw new Error(`${sel.name} returned no signature, so nothing was sent.`);
    const b58 = base58(new Uint8Array(sig));
    return { signature: b58, sentByWallet: true };
  }
  const out = await feature.signTransaction(...inputs);
  const signed = out && out[0] && out[0].signedTransaction;
  if (!signed) throw new Error(`${sel.name} returned no signed transaction, so nothing was sent.`);
  return { bytes: new Uint8Array(signed), sentByWallet: false };
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes) {
  const digits = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = "";
  for (const b of bytes) { if (b === 0) out += "1"; else break; }
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
  return out;
}
