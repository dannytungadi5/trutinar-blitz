// The panel under the write button, for the part of a public round that happens after the second
// seat arrives. Until now the panel only knew one state, the wait for a second player, and it kept
// painting that sentence while both seats were in, both rulings were written and the window was
// running. On 21 Dec 2026 that is exactly what a player saw on a live round: the round had started,
// the votes were on the rollup, and the page still said nothing was written until a second player
// arrived.
//
// So the phases are named here, in one place, with the words the page shows for each of them, and
// the wallet's own status lines are mapped to them. The mapping is tested against the strings
// wallet.js actually emits (roundpanel.test.mjs greps for them), so the panel cannot drift back to
// a stale sentence without a test failing.

/** What the layer is called in a sentence a player reads. */
export function layerName(layer) {
  return layer === "rollup" ? "Ephemeral Rollup" : "Solana base layer";
}

/**
 * Which phase of a live round a wallet status line means, or null when the line is not one of
 * them. Seconds come from the countdown the wallet itself prints.
 */
export function phaseFromStatus(text) {
  const s = String(text || "").trim();
  const countdown = /^waiting for the cluster to pass the window: (\d+)s$/.exec(s);
  if (countdown) return { phase: "live", seconds: Number(countdown[1]) };
  if (/^sign: your ruling$/.test(s)) return { phase: "live" };
  if (/^your seat is in$/.test(s)) return { phase: "live" };
  if (/^waiting for the window to close$/.test(s)) return { phase: "live" };
  if (/^the cluster still reads the window as open/.test(s)) return { phase: "closing" };
  if (/^sign: commit the room and hand it back to the base layer$/.test(s)) return { phase: "closing" };
  if (/^the other seat already closed this room on the rollup$/.test(s)) return { phase: "closing" };
  if (/^waiting for the room to come back to the base layer$/.test(s)) return { phase: "closing" };
  if (/^sign: write the record on the base layer$/.test(s)) return { phase: "recording" };
  if (/^the room is already back on the base layer, so only the record is left$/.test(s)) return { phase: "recording" };
  return null;
}

/**
 * The status line, the panel body and the button label for one phase of a live round.
 * `seconds` is what is left of the ruling window; it is only used by the live phase.
 */
export function phasePanel({ phase, layer, seconds, roomId, hourText }) {
  const on = layerName(layer);
  if (phase === "live") {
    const left = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : null;
    if (left !== null && left <= 0) {
      return {
        phase,
        status: `round live \u00b7 the window has closed \u00b7 closing the room on the ${on}`,
        html: `<strong>The ruling window has closed.</strong> This page is closing the room on the ${on} now, then handing it back to the Solana base layer and writing the record there. That is the last step, and it needs this tab to stay open until the record appears.`,
        button: "Closing the round",
      };
    }
    return {
      phase,
      status: `round live \u00b7 both seats in \u00b7 the window closes in ${left === null ? "under a minute" : left + "s"}`,
      html: `<strong>The round is live: both seats are in.</strong> Your ruling is written on the ${on}. The sixty second window is running${left === null ? "" : `, ${left} seconds left`}. When it closes, this page closes the room, hands it back to the Solana base layer and writes the record. Keep this tab open: a tab closed now leaves the round unrecorded.`,
      button: "Round in progress",
    };
  }
  if (phase === "closing") {
    return {
      phase,
      status: `window closed \u00b7 closing the room on the ${on} and handing it back`,
      html: `<strong>The window is closed.</strong> This page is closing the room on the ${on} and handing it back to the Solana base layer. The record is written there next, from the state the rollup wrote. Keep this tab open until it appears.`,
      button: "Closing the round",
    };
  }
  if (phase === "recording") {
    return {
      phase,
      status: "the room is back on the Solana base layer \u00b7 writing the record",
      html: `<strong>The room is back on the Solana base layer.</strong> Writing the record now. This is the last step of the round${roomId ? ` for room ${roomId}` : ""}${hourText ? `, the ${hourText} round` : ""}.`,
      button: "Writing the record",
    };
  }
  return null;
}
