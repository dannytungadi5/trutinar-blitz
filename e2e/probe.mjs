// Probe: delegate a room, then simulate the rollup vote and print the rollup's own logs.
import fs from "node:fs";
import crypto from "node:crypto";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";

const BASE = "https://api.devnet.solana.com";
const ER = "https://devnet.magicblock.app";
const PROGRAM = new PublicKey("Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni");
const DLP = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const MINT = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");

const base = new Connection(BASE, "confirmed");
const er = new Connection(ER, "confirmed");
const host = Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync("/workspace/keys/deployer.json", "utf8"))));

const sha = (s) => crypto.createHash("sha256").update(s).digest();
const disc = (n) => sha(`global:${n}`).subarray(0, 8);
const u8 = (n) => Buffer.from([n]);
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const cat = (...p) => Buffer.concat(p);
const roomId = Date.now() % 1000000;
const evidenceHash = sha("probe-" + roomId);
const pda = (seeds, prog) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const roomPda = pda([Buffer.from("room"), MINT.toBuffer(), u64(roomId)], PROGRAM);
const bufferPda = pda([Buffer.from("buffer"), roomPda.toBuffer()], PROGRAM);
const delRecord = pda([Buffer.from("delegation"), roomPda.toBuffer()], DLP);
const delMeta = pda([Buffer.from("delegation-metadata"), roomPda.toBuffer()], DLP);
const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data });
const K = (pubkey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });

const send = async (conn, ixs, signers, label) => {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
  console.log(`${label}: ${sig}`);
  return sig;
};

(async () => {
  console.log("room", roomPda.toBase58(), "id", roomId);
  await send(base, [ix([K(host.publicKey, true, true), K(roomPda, false, true), K(SystemProgram.programId)],
    cat(disc("create_room"), u64(roomId), MINT.toBuffer(), u8(1), u8(2), u16(420), evidenceHash))], [host], "create_room");
  await send(base, [ix([K(host.publicKey, true, true), K(roomPda, false, true)], cat(disc("join_room"), u8(0)))], [host], "join_room");
  await send(base, [ix([K(host.publicKey, true, true), K(roomPda, false, true), K(bufferPda, false, true), K(SystemProgram.programId)],
    cat(disc("prepare_delegate_room"), MINT.toBuffer(), u64(roomId)))], [host], "prepare");
  await send(base, [ix([K(host.publicKey, true, true), K(roomPda, false, true), K(DLP), K(SystemProgram.programId)],
    cat(disc("assign_delegate_room"), MINT.toBuffer(), u64(roomId)))], [host], "assign");
  await send(base, [ix([K(host.publicKey, true, true), K(roomPda, false, true), K(bufferPda, false, true), K(delRecord, false, true),
    K(delMeta, false, true), K(DLP), K(PROGRAM), K(SystemProgram.programId)],
    cat(disc("delegate_room"), MINT.toBuffer(), u64(roomId), u32(0), new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57").toBuffer()))], [host], "delegate");

  // what the rollup thinks of the account
  const erInfo = await er.getAccountInfo(roomPda);
  console.log("rollup account:", erInfo ? `${erInfo.data.length} bytes owner ${erInfo.owner.toBase58()}` : "not served");

  const voteIx = ix([K(roomPda, false, true), K(host.publicKey, true, false), K(PROGRAM)], cat(disc("submit_verdict"), u8(1), u8(0)));
  const tx = new Transaction().add(voteIx);
  tx.feePayer = host.publicKey;
  tx.recentBlockhash = (await er.getLatestBlockhash("confirmed")).blockhash;
  tx.sign(host);
  const sim = await er.simulateTransaction(tx);
  console.log("simulation err:", JSON.stringify(sim.value.err));
  for (const l of sim.value.logs || []) console.log("  ", l);
  try {
    const sig2 = await sendAndConfirmTransaction(er, new Transaction().add(voteIx), [host], { commitment: "confirmed" });
    console.log("vote sent:", sig2);
  } catch (e) {
    console.log("vote send FAILED:", e.message);
    try { const lg = await e.getLogs(er); console.log(JSON.stringify(lg)); } catch (x) {}
  }
})().catch((e) => { console.error("FAILED", e.message || e); process.exit(1); });
