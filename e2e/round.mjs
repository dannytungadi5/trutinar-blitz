// End-to-end round for the Blitz build: base -> rollup -> base.
// Every signature it prints is a real devnet transaction.
import fs from "node:fs";
import crypto from "node:crypto";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction, LAMPORTS_PER_SOL,
} from "@solana/web3.js";

const BASE = "https://api.devnet.solana.com";
const ER = "https://devnet.magicblock.app";
const PROGRAM = new PublicKey("Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni");
const DLP = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const MAGIC = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CTX = new PublicKey("MagicContext1111111111111111111111111111111");
const MINT = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"); // BONK, only used as a seed

const base = new Connection(BASE, "confirmed");
const er = new Connection(ER, "confirmed");

const host = Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync("/workspace/keys/deployer.json", "utf8"))));
const second = Keypair.generate();

const sha = (s) => crypto.createHash("sha256").update(s).digest();
const disc = (name) => sha(`global:${name}`).subarray(0, 8);
const u8 = (n) => Buffer.from([n]);
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const cat = (...p) => Buffer.concat(p);
const log = (...a) => console.log(...a);
const link = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

const roomId = Date.now() % 1000000;
const evidenceHash = sha("blitz-er-round-1");
const fragility = 420;

const pda = (seeds, program) => PublicKey.findProgramAddressSync(seeds, program)[0];
const roomPda = pda([Buffer.from("room"), MINT.toBuffer(), u64(roomId)], PROGRAM);
const verdictPda = pda([Buffer.from("verdict"), MINT.toBuffer(), u64(roomId)], PROGRAM);
const playerPda = (auth) => pda([Buffer.from("player"), auth.toBuffer()], PROGRAM);
const bufferPda = pda([Buffer.from("buffer"), roomPda.toBuffer()], PROGRAM);
const delRecord = pda([Buffer.from("delegation"), roomPda.toBuffer()], DLP);
const delMeta = pda([Buffer.from("delegation-metadata"), roomPda.toBuffer()], DLP);

const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data });
const K = (pubkey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });

async function send(conn, ixs, signers, label) {
  const tx = new Transaction().add(...ixs);
  let sig;
  try {
    sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
  } catch (e) {
    console.log(`  ${label} FAILED: ${e.message}`);
    try { const lg = await e.getLogs(conn); console.log("  logs:", JSON.stringify(lg)); } catch (x) { console.log("  no logs:", x.message); }
    throw e;
  }
  log(`  ${label}: ${sig}`);
  log(`    ${link(sig)}`);
  return sig;
}

async function owner(conn, key) {
  const info = await conn.getAccountInfo(key);
  return info ? info.owner.toBase58() : null;
}

(async () => {
  log(`room ${roomPda.toBase58()}  id ${roomId}`);
  log(`verdict ${verdictPda.toBase58()}`);
  log(`host ${host.publicKey.toBase58()}  second ${second.publicKey.toBase58()}`);

  // fund the second seat
  await send(base, [SystemProgram.transfer({ fromPubkey: host.publicKey, toPubkey: second.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })], [host], "fund second seat");

  // 1. case files
  for (const who of [host, second]) {
    const p = playerPda(who.publicKey);
    if (await base.getAccountInfo(p)) { log(`  player ${who.publicKey.toBase58()} already open`); continue; }
    await send(base, [ix([K(who.publicKey, true, true), K(p, false, true), K(SystemProgram.programId)], disc("init_player"))], [who], "init_player");
  }

  // 2. open the room and seat the host only. The second seat is not taken yet, because the
  // sixty-second window opens inside that very join_room.
  await send(base, [ix([
    K(host.publicKey, true, true), K(roomPda, false, true), K(SystemProgram.programId),
  ], cat(disc("create_room"), u64(roomId), MINT.toBuffer(), u8(2), u8(0), u16(fragility), evidenceHash))], [host], "create_room");
  await send(base, [ix([K(host.publicKey, true, true), K(roomPda, false, true)], cat(disc("join_room"), u8(0)))], [host], "join_room host");

  // 3. hand the room to the rollup BEFORE the second seat exists. Signed after the clock started,
  // this was the transaction a slow wallet approval spent the round on.
  // The three delegation steps go in ONE transaction. Split across three, the room sits zeroed
  // between the buffer copy and the delegation CPI, the rollup can clone that zeroed state, and
  // every write to the room then fails its discriminator check.
  await send(base, [
    ix([K(host.publicKey, true, true), K(roomPda, false, true), K(bufferPda, false, true), K(SystemProgram.programId)],
      cat(disc("prepare_delegate_room"), MINT.toBuffer(), u64(roomId))),
    ix([K(host.publicKey, true, true), K(roomPda, false, true), K(DLP), K(SystemProgram.programId)],
      cat(disc("assign_delegate_room"), MINT.toBuffer(), u64(roomId))),
    ix([K(host.publicKey, true, true), K(roomPda, false, true), K(bufferPda, false, true), K(delRecord, false, true),
      K(delMeta, false, true), K(DLP), K(PROGRAM), K(SystemProgram.programId)],
      cat(disc("delegate_room"), MINT.toBuffer(), u64(roomId), u32(0), new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57").toBuffer())),
  ], [host], "delegate_room (base, one transaction, before the clock)");
  log(`  room owner after delegate: ${await owner(base, roomPda)}`);
  log(`  delegation program is ${DLP.toBase58()}`);
  for (let i = 0; i < 30; i++) {
    const seen = await er.getAccountInfo(roomPda);
    if (seen) { log(`  the rollup serves the room: ${seen.data.length} bytes, owner ${seen.owner.toBase58()}`); break; }
    await new Promise((r) => setTimeout(r, 2000));
    if (i === 29) log("  the rollup still does not serve the room after 60s");
  }

  // 3b. the second seat joins on the rollup: that join fills the room and starts the clock there
  await send(er, [ix([K(second.publicKey, true, true), K(roomPda, false, true)], cat(disc("join_room"), u8(0)))], [second], "join_room second (rollup, starts the clock)");
  const afterJoin = await er.getAccountInfo(roomPda);
  if (!afterJoin) throw new Error("the rollup does not serve the room after the second join");

  // 4. vote on the rollup
  for (const [who, vote, tag] of [[host, 1, 0], [second, 2, 1]]) {
    await send(er, [ix([K(roomPda, false, true), K(who.publicKey, true, false), K(PROGRAM)], cat(disc("submit_verdict"), u8(vote), u8(tag)))], [who], `submit_verdict ${vote === 1 ? "RUG" : "REAL"} (rollup)`);
  }

  // 5. wait out the 60s window, then close on the rollup
  const info = await er.getAccountInfo(roomPda);
  const data = info.data;
  const windowEnd = Number(data.readBigInt64LE(8 + 32 + 32 + 8 + 1 + 1 + 1 + 8 + 8));
  log(`  window ended at ${new Date(windowEnd * 1000).toISOString()}`);
  let wait = windowEnd + 6 - Math.floor(Date.now() / 1000);
  while (wait > 0) { log(`  waiting ${wait}s for the window`); await new Promise((r) => setTimeout(r, Math.min(wait, 30) * 1000)); wait = windowEnd + 6 - Math.floor(Date.now() / 1000); }
  await send(er, [ix([K(roomPda, false, true), K(host.publicKey, true, false)], disc("close_room"))], [host], "close_room (rollup)");

  // 6. commit and hand the room back
  await send(er, [ix([
    K(host.publicKey, true, true), K(roomPda, false, true), K(MAGIC_CTX, false, true), K(MAGIC),
  ], disc("undelegate_room"))], [host], "undelegate_room (rollup)");

  // 7. wait for the callback to return the room to this program
  for (let i = 0; i < 40; i++) {
    const o = await owner(base, roomPda);
    if (o === PROGRAM.toBase58()) { log(`  room is back on the base layer, owner ${o}`); break; }
    await new Promise((r) => setTimeout(r, 3000));
    if (i === 39) throw new Error(`room still owned by ${o} after 120s`);
  }

  // 8. write the record on the base layer
  await send(base, [ix([
    K(roomPda, false, true), K(verdictPda, false, true), K(host.publicKey, true, true), K(SystemProgram.programId),
  ], cat(disc("record_result"), u16(fragility), evidenceHash))], [host], "record_result (base)");

  const v = await base.getAccountInfo(verdictPda);
  log(`verdict account: ${v ? v.data.length + " bytes, owner " + v.owner.toBase58() : "MISSING"}`);
  log(`https://explorer.solana.com/address/${verdictPda.toBase58()}?cluster=devnet`);
})().catch((e) => { console.error("FAILED:", e.message || e); process.exit(1); });
