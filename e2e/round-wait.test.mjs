// The wait that killed the 20:00 round, tested against a fake chain.
import assert from "node:assert/strict";
import { waitForRecord } from "./round-wait.mjs";

let checks = 0;
const ok = (n) => { checks++; console.log("  ok  " + n); };
const roomAt = (winEnd, state) => ({ data: (() => { const b = Buffer.alloc(518); b[82] = state; b.writeBigInt64LE(BigInt(winEnd), 99); return b; })() });

// A clock the test moves, and a sleep that moves it: no real waiting.
const makeClock = (start) => {
  let t = start;
  return { now: () => t, sleep: async (ms) => { t += Math.round(ms / 1000); }, advance: (s) => { t += s; } };
};

// 1. The record lands four seconds after the close point, which is exactly the case the old
//    sixty-second poll missed: 60 s from the second write ends before window_end + 7.
{
  const c = makeClock(1000);
  const winEnd = 1060;                       // window ends 60 s after the start
  let verdict = null;
  setTimeout(() => {}, 0);
  const lines = [];
  const p = waitForRecord({
    readRoom: async () => { c.advance(0); const s = c.now(); if (s >= winEnd + 11) { verdict = { len: 228 }; } return roomAt(winEnd, s >= winEnd ? 2 : 1); },
    readVerdict: async () => { c.advance(0); if (c.now() >= winEnd + 11) verdict = { len: 228 }; return verdict; },
    now: c.now, sleep: c.sleep, log: (l) => lines.push(l),
  });
  const r = await p;
  assert.ok(r.verdict, "the record must be found when it lands after the close point");
  assert.equal(r.gaveUp, false);
  assert.ok(r.waitedSeconds > 60, "the wait must outlast a sixty second poll (waited " + r.waitedSeconds + "s)");
  assert.ok(r.waitedSeconds >= 68, "the wait must reach the close point plus a few seconds");
  ok("a record that lands after the close point is found (waited " + r.waitedSeconds + "s)");
}

// 2. No record ever: the wait ends only after its budget past the close point, and says so.
{
  const c = makeClock(2000);
  const r = await waitForRecord({
    readRoom: async () => roomAt(2060, 2),
    readVerdict: async () => null,
    now: c.now, sleep: c.sleep, log: () => {},
  });
  assert.equal(r.verdict, null);
  assert.equal(r.gaveUp, true);
  assert.ok(r.waitedSeconds >= 60 + 7 + 90, "the budget must run past window_end + margin + 90 (waited " + r.waitedSeconds + "s)");
  ok("no record: gives up only after the round's own budget (" + r.waitedSeconds + "s)");
}

// 3. A room that cannot be read yet does not crash the wait and does not make it give up early.
{
  const c = makeClock(3000);
  let reads = 0;
  const r = await waitForRecord({
    readRoom: async () => { reads++; return reads > 5 ? roomAt(3060, 3) : null; },
    readVerdict: async () => (c.now() > 3070 ? { len: 228 } : null),
    now: c.now, sleep: c.sleep, log: () => {},
  });
  assert.ok(r.verdict, "the record is still found after an unreadable room");
  ok("an unreadable room at first is survived");
}

// 4. The record that is already there is returned at once, with no waiting.
{
  const c = makeClock(4000);
  const r = await waitForRecord({ readRoom: async () => roomAt(4060, 3), readVerdict: async () => ({ len: 228 }), now: c.now, sleep: c.sleep, log: () => {} });
  assert.ok(r.verdict);
  assert.equal(r.waitedSeconds, 0);
  ok("an existing record returns immediately");
}

console.log(`\n${checks} checks passed`);
