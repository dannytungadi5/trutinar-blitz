import { Connection, PublicKey } from "@solana/web3.js";

const PROGRAM = new PublicKey("Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni");
const MINT = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
const roomId = 787053;
const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(roomId));
const [room] = PublicKey.findProgramAddressSync([Buffer.from("room"), MINT.toBuffer(), b], PROGRAM);
const [verdict] = PublicKey.findProgramAddressSync([Buffer.from("verdict"), MINT.toBuffer(), b], PROGRAM);
console.log("room   ", room.toBase58());
console.log("verdict", verdict.toBase58());

const base = new Connection("https://api.devnet.solana.com", "confirmed");
const sigs = await base.getSignaturesForAddress(room, { limit: 20 });
console.log("\nroom signatures (oldest last):");
for (const s of sigs.reverse()) {
  const tx = await base.getTransaction(s.signature, { maxSupportedTransactionVersion: "maxSupportedTransactionVersion" in {} ? 0 : 0 });
  const logs = (tx?.meta?.logMessages || []).filter((l) => l.includes("Instruction:")).map((l) => l.replace("Program log: Instruction: ", ""));
  console.log(`${s.signature}  slot ${s.slot}  ${logs.join(",")}  err=${s.err ? JSON.stringify(s.err) : "none"}`);
}
const vs = await base.getSignaturesForAddress(verdict, { limit: 5 });
console.log("\nverdict signatures:", vs.map((s) => s.signature).join(" "));
