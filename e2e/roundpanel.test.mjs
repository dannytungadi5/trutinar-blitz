// Tests for the round panel: the mapping from the wallet's status lines to a phase, and the words
// each phase shows. The strings are not invented here, they are read out of wallet.js, so a status
// line that gets renamed in the wallet fails this test instead of quietly leaving the panel stale.
import fs from "node:fs";
import assert from "node:assert/strict";
import { phaseFromStatus, phasePanel, layerName } from "../roundpanel.js";

const walletSrc = fs.readFileSync(new URL("../wallet.js", import.meta.url), "utf8");
let checks = 0;
const ok = (name) => { checks++; console.log("  ok  " + name); };

// 1. every status line the mapping depends on is really emitted by wallet.js
const emitted = [
  "sign: your ruling",
  "your seat is in",
  "waiting for the window to close",
  "sign: commit the room and hand it back to the base layer",
  "the other seat already closed this room on the rollup",
  "waiting for the room to come back to the base layer",
  "sign: write the record on the base layer",
  "the room is already back on the base layer, so only the record is left",
];
for (const line of emitted) {
  assert.ok(walletSrc.includes(`"${line}"`) || walletSrc.includes(`\`${line}\``), `wallet.js no longer emits: ${line}`);
  assert.ok(phaseFromStatus(line), `no phase for a line wallet.js emits: ${line}`);
}
ok("every mapped status line is one wallet.js really emits");

// 2. the countdown the wallet prints carries its seconds into the live phase
assert.deepEqual(phaseFromStatus("waiting for the cluster to pass the window: 23s"), { phase: "live", seconds: 23 });
assert.equal(phaseFromStatus("waiting for the cluster to pass the window: 0s").phase, "live");
ok("the cluster countdown becomes the live phase with its seconds");

// 3. lines that are not phases stay unclaimed, so signature prompts are never overwritten
for (const line of ["sign: open the round room and take the first seat", "sent, waiting for the chain to confirm", "round +   120 ms \u00b7 wallet: asked to sign", ""]) {
  assert.equal(phaseFromStatus(line), null, `this line must not be treated as a phase: ${line}`);
}
ok("signature and confirmation lines are left alone");

// 4. the live panel clears the waiting sentence and names the layer, the seats and the window
const live = phasePanel({ phase: "live", layer: "rollup", seconds: 42, roomId: "499404", hourText: "20:00" });
assert.ok(!/nothing is written until a second player/.test(live.html), "the live panel still carries the waiting sentence");
assert.ok(/both seats are in/i.test(live.html), "the live panel must say both seats are in");
assert.ok(/Ephemeral Rollup/.test(live.html), "the live panel must name the rollup when the round is on it");
assert.ok(/42 seconds left/.test(live.html), "the live panel must carry the countdown");
assert.ok(/closes the room, hands it back to the Solana base layer and writes the record/.test(live.html), "the live panel must say what happens next");
assert.equal(live.button, "Round in progress");
assert.ok(/42s/.test(live.status), "the status line carries the countdown too");
ok("live phase: both seats in, countdown, layer, and the close named");

// 5. once the countdown reaches zero the same phase says the window has closed
const zero = phasePanel({ phase: "live", layer: "rollup", seconds: 0 });
assert.ok(/ruling window has closed/i.test(zero.html), "a spent window must say so");
assert.ok(!/seconds left/.test(zero.html));
ok("live phase at zero seconds says the window has closed");

// 6. the closing phase names the rollup and the base layer, in that order of work
const closing = phasePanel({ phase: "closing", layer: "rollup" });
assert.ok(/closing the room on the Ephemeral Rollup/.test(closing.html));
assert.ok(/handing it back to the Solana base layer/.test(closing.html));
assert.ok(!/nothing is written until a second player/.test(closing.html));
ok("closing phase names the rollup and the hand-back");

// 7. the recording phase says where the record is written and names the room
const rec = phasePanel({ phase: "recording", layer: "rollup", roomId: "499404", hourText: "20:00" });
assert.ok(/room is back on the Solana base layer/i.test(rec.html));
assert.ok(/room 499404/.test(rec.html));
assert.equal(rec.button, "Writing the record");
ok("recording phase names the base layer and the room");

// 8. a round that could not be delegated is never described as being on the rollup
const onBase = phasePanel({ phase: "live", layer: "base", seconds: 10 });
assert.ok(/Solana base layer/.test(onBase.html));
assert.ok(!/Ephemeral Rollup/.test(onBase.html), "a base-layer round must not claim the rollup");
assert.equal(layerName("base"), "Solana base layer");
ok("a base-layer round never claims the rollup");

console.log(`\n${checks} checks passed`);
