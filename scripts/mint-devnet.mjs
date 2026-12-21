// Devnet only. Mints the ruling collection, and mints one ruling asset, with the SAME instruction
// builder the page uses (mintasset.js), so what lands here is the byte-for-byte thing a player's
// wallet would sign. The collection is signed by the project's own devnet key on this machine.
// The asset run uses a throwaway wallet funded from that key, standing in for a player whose SOL
// came from the faucet.
//
//   node scripts/mint-devnet.mjs collection
//   node scripts/mint-devnet.mjs asset <room> <record> [--collection <mint>]
import * as web3 from "../vendor/web3.js";
import { Keypair, Connection, PublicKey, Transaction, LAMPORTS_PER_SOL } from "../vendor/web3.js";
import { buildAssetInstructions, metadataAddress, editionAddress, associatedAddress, COLLECTION_MINT, MINT_SPACE } from "../mintasset.js";
import { readFileSync } from "node:fs";

const RPC = "https://api.devnet.solana.com";
// No deployment id and no key path in the tree: both come from the environment, so this file
// names no host and no home directory.
const ORIGIN = process.env.TRUTINAR_ORIGIN || "";
const KEY = process.env.TRUTINAR_KEYPAIR || "";
if (!ORIGIN) { console.error("set TRUTINAR_ORIGIN to the host whose /api/asset this asset points at"); process.exit(1); }
if (!KEY) { console.error("set TRUTINAR_KEYPAIR to the payer keypair file"); process.exit(1); }
const mode = process.argv[2];

const conn = new Connection(RPC, "confirmed");
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY, "utf8"))));
const rent = await conn.getMinimumBalanceForRentExemption(MINT_SPACE);

function show(label, v) { console.log(`${label}: ${v}`); }

// sendAndConfirmTransaction subscribes over a websocket, which needs a browser. The page's own
// path polls instead (wallet.js landedOrNot), so this does the same: send, then ask the chain.
async function send(conn, tx, signers) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const st = await conn.getSignatureStatus(sig, { searchTransactionHistory: true });
    const v = st && st.value;
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
      if (v.err) throw new Error(`transaction ${sig} landed with an error: ${JSON.stringify(v.err)}`);
      return sig;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`transaction ${sig} was not confirmed within 90 seconds`);
}

async function readBack(mint) {
  const mintInfo = await conn.getAccountInfo(new PublicKey(mint));
  const d = mintInfo.data;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const mintAuthority = d.slice(4, 36).every((b) => b === 0) ? null : new PublicKey(d.slice(4, 36)).toBase58();
  show("mint owner is the token program", mintInfo.owner.toBase58() === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  show("decimals", d[44]);
  show("supply", dv.getBigUint64(36, true).toString());
  show("mint authority", mintAuthority === null ? "none (the master edition holds it)" : mintAuthority);
  const meta = await conn.getAccountInfo(metadataAddress(web3, mint));
  if (!meta) { show("metadata account", "MISSING"); return; }
  const mv = new DataView(meta.data.buffer, meta.data.byteOffset, meta.data.byteLength);
  let at = 1 + 32 + 32;
  const str = () => { const len = mv.getUint32(at, true); at += 4; const s = new TextDecoder().decode(meta.data.slice(at, at + len)); at += len; return s; };
  show("metadata name", JSON.stringify(str()));
  show("metadata symbol", JSON.stringify(str()));
  show("metadata uri", str());
  const ed = await conn.getAccountInfo(editionAddress(web3, mint));
  show("master edition account", ed ? `present (${ed.data.length} bytes)` : "MISSING");
  show("metadata update authority", new PublicKey(meta.data.slice(1, 33)).toBase58());
  show("metadata mint", new PublicKey(meta.data.slice(33, 65)).toBase58());
}

if (mode === "collection") {
  const mint = Keypair.generate();
  const ix = buildAssetInstructions(web3, {
    player: payer.publicKey.toBase58(),
    mint: mint.publicKey.toBase58(),
    rentLamports: rent,
    name: "Trutinar rulings",
    symbol: "TRUT",
    uri: `${ORIGIN}/api/asset?collection=1`,
    collection: null,
  });
  const tx = new Transaction().add(...ix);
  const sig = await send(conn, tx, [payer, mint]);
  show("collection mint", mint.publicKey.toBase58());
  show("transaction", sig);
  await readBack(mint.publicKey.toBase58());
} else if (mode === "asset") {
  const [room, record] = process.argv.slice(3);
  const ci = process.argv.indexOf("--collection");
  const collection = ci > 0 ? process.argv[ci + 1] : COLLECTION_MINT;
  // The asset describes the record; read what the record says so the words match the chain.
  const doc = await (await fetch(`${ORIGIN}/api/asset?room=${room}&record=${record}`)).json();
  if (doc.error) { console.log("the record will not support an asset:", doc.error); process.exit(1); }
  const player = Keypair.generate();
  show("stand-in player", player.publicKey.toBase58());
  const fund = new Transaction().add(web3.SystemProgram.transfer({
    fromPubkey: payer.publicKey, toPubkey: player.publicKey, lamports: Math.round(0.03 * LAMPORTS_PER_SOL),
  }));
  show("funded from the project devnet key", await send(conn, fund, [payer]));
  show("player balance", (await conn.getBalance(player.publicKey)) / LAMPORTS_PER_SOL);
  const mint = Keypair.generate();
  const ix = buildAssetInstructions(web3, {
    player: player.publicKey.toBase58(),
    mint: mint.publicKey.toBase58(),
    rentLamports: rent,
    name: doc.name,
    symbol: doc.symbol,
    uri: `${ORIGIN}/api/asset?room=${room}&record=${record}`,
    collection,
  });
  const tx = new Transaction().add(...ix);
  const sig = await send(conn, tx, [player, mint]);
  show("asset mint", mint.publicKey.toBase58());
  show("transaction", sig);
  show("asset holder token account", associatedAddress(web3, player.publicKey, mint.publicKey).toBase58());
  show("rent paid, SOL", (rent / LAMPORTS_PER_SOL).toFixed(6));
  await readBack(mint.publicKey.toBase58());
  show("player balance after", (await conn.getBalance(player.publicKey)) / LAMPORTS_PER_SOL);
} else {
  console.log("usage: node scripts/mint-devnet.mjs collection | asset <room> <record> [--collection <mint>]");
  process.exit(1);
}
