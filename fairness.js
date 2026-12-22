// Fairness module: the single place where the fairness mechanism and every word about
// it live. No other screen, label or footer may describe it differently.
//
// What is actually true on chain today: a vote is written in plaintext when the player
// taps, it is readable as soon as it lands, and the only protection a seat has is the
// sixty-second window. Commit-reveal is not implemented, and no verifiable random
// function is proven on chain, so neither word may appear as a claim about this build.
// If either is ever implemented, only this file changes.

export const FAIRNESS = {
  id: "open-votes-v1",
  mechanism: "open votes",
  // Short label used on the room and share card.
  label: "open votes",
  // One sentence, plain, no marketing.
  sentence:
    "A vote is written in plaintext the moment a seat taps it, so the other seats can read it as soon as it lands. The sixty-second window is the only thing standing between a late seat and a copy.",
  // What it is not. Kept explicit so no screen has to improvise.
  limits: [
    "Commit-reveal is not implemented on chain, and no verifiable random function is proven on chain. Neither word describes this build.",
    "A room that records a draw nonce has a nonce on chain; the proof is a commitment to the room key and the nonce, not to a case id or a mint, so the label says case drawn (nonce recorded) and no more.",
  ],
  // Provenance of the draw, used by the verdict card and the reader.
  drawLabel(drawNonce) {
    return drawNonce && String(drawNonce) !== "0" ? "case drawn (nonce recorded)" : "case not drawn";
  },
  // The honest status of the on-chain return path (README deploy note 7). Never upgraded
  // to a claim that it works until a room actually comes home.
  returnPath: {
    proven: false,
    sentence:
      "A room was brought home to the program in the featured round on 22 December, and the record was written from the state the rollup left. That round was driven by a script, so this build does not claim that two independent players have exercised the return path.",
  },
};

export function fairnessLine() {
  return `${FAIRNESS.label}: ${FAIRNESS.sentence}`;
}
