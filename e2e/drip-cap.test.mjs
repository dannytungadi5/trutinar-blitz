// The drip budget, checked against the source that gets deployed and against the funder's balance.
// The audit found that 0.2 SOL a day is six drips, which is thin for a judging day; the cap is now
// 0.36 SOL, twelve drips. This proves the arithmetic rather than describing it.
import fs from "node:fs";
import assert from "node:assert/strict";
import w from "@solana/web3.js";

const src = fs.readFileSync("/workspace/trutinar-blitz/dripapi.mjs", "utf8");
const num = (name) => Number(new RegExp(`${name}\\s*=\\s*([0-9_]+)`).exec(src)[1].replace(/_/g, ""));
const LAMPORTS = num("const LAMPORTS");
const CAP = num("CAP_GLOBAL_LAMPORTS");
const FEE = num("const FEE");
const dripSol = LAMPORTS / 1e9;
const capSol = CAP / 1e9;
const perDay = Math.floor(CAP / LAMPORTS);
console.log(`drip ${dripSol} SOL, cap ${capSol} SOL a day, that is ${perDay} drips, fee ${FEE} lamports each`);

assert.ok(dripSol > 0 && dripSol < 0.1, "a drip must stay a small amount");
assert.equal(perDay, 12, `the cap must serve twelve drips a day, it serves ${perDay}`);
assert.ok(perDay * LAMPORTS <= CAP, "twelve drips must fit inside the cap");
assert.ok((perDay + 1) * LAMPORTS > CAP, "a thirteenth drip must be refused by the cap");

// The cap must never promise more than the wallet can pay: the float check refuses a drip the
// balance cannot cover, and that check is what keeps a raised cap from overdrawing.
const c = new w.Connection("https://api.devnet.solana.com", "confirmed");
const funder = w.Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync("/workspace/keys/drip-funder.json", "utf8"))));
const balance = (await c.getBalance(funder.publicKey)) / 1e9;
console.log(`funder ${funder.publicKey.toBase58()} holds ${balance} SOL`);
assert.ok(balance > capSol, `the float (${balance} SOL) must cover the daily cap (${capSol} SOL)`);
assert.ok(balance >= perDay * (dripSol) , "the float must be able to pay for a full day of drips");
console.log(`headroom after a full day: ${(balance - perDay * dripSol).toFixed(4)} SOL`);
console.log("\nDRIP-CAP-OK: 12 drips a day, inside the cap, inside the float");
