// How long a driver waits for a round's record.
//
// The 20:00 round on 21 Dec 2026 died here: the driver polled for the verdict account for sixty
// seconds from the second write and then closed the browsers. The window is sixty seconds from the
// second join and close_room is refused until the cluster clock passes window_end + 5, so the close
// lands a few seconds after that poll's last look. The pages were still working when the driver
// killed them.
//
// So the wait is the round's own clock, not a fixed number: read window_end off the room, treat the
// close point as window_end + 7, and keep waiting for the verdict until well past it. The module is
// separate from the browser so it can be tested without a room, the same way delegate-wait.mjs is.

/**
 * @param {object} o
 * @param {() => Promise<{data: Uint8Array}|null>} o.readRoom   the room account, from the layer that owns it
 * @param {() => Promise<any|null>} o.readVerdict               the verdict account
 * @param {() => number} [o.now]                                 seconds, injected so a test can move the clock
 * @param {(ms:number) => Promise<void>} [o.sleep]
 * @param {(line:string) => void} [o.log]
 * @param {number} [o.margin]                seconds after window_end before the close is allowed (grace 5 + 2)
 * @param {number} [o.afterWindowSeconds]    how long past the close point to keep waiting
 */
export async function waitForRecord({
  readRoom,
  readVerdict,
  now = () => Math.floor(Date.now() / 1000),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = () => {},
  margin = 7,
  afterWindowSeconds = 90,
  windowLookupSeconds = 20,
}) {
  const started = now();
  // 1. the round's own window, read off the room. A room that cannot be read yet is not an error:
  //    the caller's room may still be confirming.
  let winEnd = 0;
  for (let i = 0; i < windowLookupSeconds && !winEnd; i++) {
    const room = await readRoom().catch(() => null);
    if (room && room.data && room.data.length > 106) {
      const w = Number(room.data.readBigInt64LE(99));
      if (w > 0) winEnd = w;
    }
    if (!winEnd) await sleep(1000);
  }
  const closeAt = winEnd ? winEnd + margin : now() + 70;
  const giveUpAt = Math.max(closeAt + afterWindowSeconds, now() + afterWindowSeconds);
  log(
    "window " +
      (winEnd ? "ends at " + new Date(winEnd * 1000).toISOString() : "unknown, assuming a minute from now") +
      ", the close is possible at " +
      new Date(closeAt * 1000).toISOString() +
      ", giving up at " +
      new Date(giveUpAt * 1000).toISOString()
  );

  // 2. the record itself. The room's state is logged as it changes, so a stall is timestamped.
  let lastState = null;
  let lastPhase = "";
  for (;;) {
    const verdict = await readVerdict().catch(() => null);
    if (verdict) {
      return { verdict, gaveUp: false, winEnd, closeAt, giveUpAt, waitedSeconds: now() - started, state: lastState };
    }
    const room = await readRoom().catch(() => null);
    const state = room && room.data && room.data.length > 82 ? room.data[82] : -1;
    const phase = now() < closeAt ? "window open, " + (closeAt - now()) + "s to the close" : "window closed";
    if (state !== lastState || phase.replace(/\d+/, "") !== lastPhase.replace(/\d+/, "")) {
      log("  room state " + state + ", " + phase);
      lastState = state;
      lastPhase = phase;
    }
    if (now() > giveUpAt) {
      log("the verdict never appeared, so the wait ends at " + new Date(giveUpAt * 1000).toISOString());
      return { verdict: null, gaveUp: true, winEnd, closeAt, giveUpAt, waitedSeconds: now() - started, state };
    }
    await sleep(3000);
  }
}
