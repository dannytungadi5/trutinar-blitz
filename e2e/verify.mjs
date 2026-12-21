// Read the record back from the base layer and print what it holds.
import { Connection, PublicKey } from "@solana/web3.js";

const BASE = "https://api.devnet.solana.com";
const PROGRAM = "Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni";
const verdictAddr = process.argv[2];
const roomAddr = process.argv[3];

const base = new Connection(BASE, "confirmed");

const read = async (addr) => {
  const info = await base.getAccountInfo(new PublicKey(addr));
  if (!info) return null;
  return { data: info.data.subarray(8), owner: info.owner.toBase58(), len: info.data.length };
};

const b58 = (buf) => new PublicKey(buf).toBase58();

(async () => {
  const v = await read(verdictAddr);
  if (!v) { console.log("verdict missing"); process.exit(1); }
  const d = v.data;
  let o = 0;
  const mint = b58(d.subarray(o, o + 32)); o += 32;
  const roomId = Number(d.readBigUInt64LE(o)); o += 8;
  const mode = d[o]; o += 1;
  const openedAt = Number(d.readBigInt64LE(o)); o += 8;
  const closedAt = Number(d.readBigInt64LE(o)); o += 8;
  const playerCount = d[o]; o += 1;
  const rug = d[o]; o += 1;
  const real = d[o]; o += 1;
  const dissent = d[o]; o += 1;
  const splitBps = d.readUInt16LE(o); o += 2;
  const seats = [...d.subarray(o, o + 8)]; o += 8;
  const simulated = d[o]; o += 1;
  const fragility = d.readUInt16LE(o); o += 2;
  const ruleSet = d[o]; o += 1;
  const evidenceHash = d.subarray(o, o + 32).toString("hex"); o += 32;
  o += 32; // draw proof hash
  const disclaimer = d.subarray(o, o + 80).toString("utf8").replace(/\0+$/, "");

  console.log(`verdict account ${verdictAddr}`);
  console.log(`  owner            ${v.owner} (this program)`);
  console.log(`  size             ${v.len} bytes`);
  console.log(`  mint             ${mint}`);
  console.log(`  room id          ${roomId}`);
  console.log(`  mode             ${mode === 0 ? "live" : "practice"}`);
  console.log(`  opened           ${new Date(openedAt * 1000).toISOString()}`);
  console.log(`  closed           ${new Date(closedAt * 1000).toISOString()}`);
  console.log(`  rulings          ${playerCount} (rug ${rug}, real ${real}, dissent ${dissent}, split ${splitBps} bps)`);
  console.log(`  seat votes       ${JSON.stringify(seats)}`);
  console.log(`  simulated seats  ${simulated}`);
  console.log(`  fragility at open ${fragility}`);
  console.log(`  rule set         ${ruleSet}`);
  console.log(`  evidence hash    ${evidenceHash}`);
  console.log(`  disclaimer       ${disclaimer}`);

  if (roomAddr) {
    const r = await read(roomAddr);
    if (!r) { console.log(`\nroom ${roomAddr} missing`); return; }
    const rd = r.data;
    const state = rd[74];
    const windowEnd = Number(rd.readBigInt64LE(99 - 8)); // not used, printed below from offset
    console.log(`\nroom account ${roomAddr}`);
    console.log(`  owner            ${r.owner} (this program)`);
    console.log(`  state byte       ${state} (3 = recorded)`);
    let seatInfo = [];
    for (let i = 0; i < 8; i++) {
      const off = 99 + i * 42;
      const player = b58(rd.subarray(off, off + 32));
      const vote = rd[off + 32];
      if (vote !== 0) seatInfo.push(`${player.slice(0, 8)} voted ${vote === 1 ? "RUG" : "REAL"}`);
    }
    console.log(`  seats that voted ${seatInfo.length ? seatInfo.join(" · ") : "none"}`);
  }
})().catch((e) => { console.error("FAILED", e.message); process.exit(1); });
