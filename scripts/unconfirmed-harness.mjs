// Devnet-only harness for the one branch that decides whether a player can accidentally write a
// second record: the confirmation that stops waiting.
//
// It runs the SHIPPED settleSignature() from wallet.js, with forged dependencies, so the branch is
// executed rather than read. Nothing here touches a cluster, signs anything or sends anything.
//
//   node scripts/unconfirmed-harness.mjs
import { settleSignature } from "../wallet.js";

const SIG = "5" + "Hx".repeat(40);
const fast = { waitMs: 60 };
let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`PASS ${name}${detail ? " · " + detail : ""}`);
  } else {
    fail++;
    console.log(`FAIL ${name}${detail ? " · " + detail : ""}`);
  }
};

// 1. A confirmation that arrives is a confirmation.
{
  const good = { context: { slot: 1 }, value: { err: null, confirmationStatus: "confirmed" } };
  const got = await settleSignature({ sig: SIG, confirm: () => Promise.resolve(good), poll: () => null, ...fast });
  ok("confirm resolves with err:null -> returns the signature", got === SIG);
}

// 2. A confirm that never resolves, with the poll finding it, is still confirmed.
{
  const got = await settleSignature({
    sig: SIG,
    confirm: () => new Promise(() => {}),
    poll: () => Promise.resolve({ confirmationStatus: "confirmed" }),
    ...fast,
  });
  ok("confirm hangs, poll finds it -> returns the signature", got === SIG);
}

// 2b. A confirmation that throws something other than an expiry is not a failed transaction: the
// chain has the last word, and a transaction the chain has is still confirmed. This is the 17:00
// case: the confirmation stopped reporting while the round had already landed.
{
  const boom = new Error("getSignatureStatuses was refused");
  const got = await settleSignature({
    sig: SIG,
    confirm: () => Promise.reject(boom),
    poll: () => Promise.resolve({ confirmationStatus: "confirmed" }),
    ...fast,
  });
  ok("confirm throws a non-expiry error, poll finds it -> returns the signature", got === SIG);
}

// 2c. …and when the chain does not have it, the outcome is UNKNOWN with the signature kept, not a
// failure claim: the transaction may still land, so the page must be able to check it later.
{
  const boom = new Error("getSignatureStatuses was refused");
  let err = null;
  try {
    await settleSignature({ sig: SIG, confirm: () => Promise.reject(boom), poll: () => Promise.resolve(null), ...fast });
  } catch (e) {
    err = e;
  }
  ok("confirm throws, poll misses -> UNCONFIRMED", err && err.code === "UNCONFIRMED", err && err.code);
  ok("…and the signature is kept for a later check", err && err.sig === SIG);
  ok("…and it names the confirmation's own error", !!err && /getSignatureStatuses was refused/.test(err.message));
}

// 2d. A confirmation that RESOLVES with a chain error is a failed transaction, not a written one.
{
  let err = null;
  try {
    await settleSignature({
      sig: SIG,
      confirm: () => Promise.resolve({ context: { slot: 1 }, value: { err: { InstructionError: [0, "Custom"] } } }),
      poll: () => Promise.resolve(null),
      ...fast,
    });
  } catch (e) {
    err = e;
  }
  ok("confirm resolves with value.err -> throws, never returns the signature", !!err && /landed with an error on chain/.test(err.message), err && err.message.slice(0, 60));
}

// 2e. A result this page cannot read is an unknown outcome, not a success: no value at all,
// and a value that is not an object. Both must keep the signature and stay UNCONFIRMED.
for (const [label, res] of [
  ["no value", { context: { slot: 1 } }],
  ["a non-object value", { context: { slot: 1 }, value: "confirmed" }],
  ["no result at all", undefined],
]) {
  let err = null;
  try {
    await settleSignature({ sig: SIG, confirm: () => Promise.resolve(res), poll: () => Promise.resolve(null), ...fast });
  } catch (e) {
    err = e;
  }
  ok(`confirm resolves with ${label} -> UNCONFIRMED, not a signature`, err && err.code === "UNCONFIRMED", err && err.code);
  ok(`…and the signature is kept (${label})`, err && err.sig === SIG);
}

// 2f. An error value that is absent is not a clean one: {err: undefined} must not be a success.
{
  let err = null;
  let got = null;
  try {
    got = await settleSignature({
      sig: SIG,
      confirm: () => Promise.resolve({ context: { slot: 1 }, value: { err: undefined } }),
      poll: () => Promise.resolve(null),
      ...fast,
    });
  } catch (e) {
    err = e;
  }
  ok("confirm resolves with err:undefined -> not a success", got === null, got === SIG ? "RETURNED A SIGNATURE" : "");
  ok("…and it is UNCONFIRMED with the signature kept", err && err.code === "UNCONFIRMED" && err.sig === SIG, err && err.code);
}

// 2g. A chain error stays a known failure even when the follow-up poll does not see the transaction.
{
  let err = null;
  let got = null;
  try {
    got = await settleSignature({
      sig: SIG,
      confirm: () => Promise.resolve({ context: { slot: 1 }, value: { err: { InstructionError: [0, "Custom"] } } }),
      poll: () => Promise.resolve(null),
      ...fast,
    });
  } catch (e) {
    err = e;
  }
  ok("chain error + poll miss -> known failure, not UNCONFIRMED", !!err && err.code !== "UNCONFIRMED" && /landed with an error on chain/.test(err.message), err && err.code);
  ok("…and no signature is returned", got === null);
}

// 3. A confirm that never resolves and a poll that never finds it is UNKNOWN, not sent.
{
  let err = null;
  try {
    await settleSignature({ sig: SIG, confirm: () => new Promise(() => {}), poll: () => Promise.resolve(null), ...fast });
  } catch (e) {
    err = e;
  }
  ok("confirm hangs, poll misses -> throws", !!err);
  ok("…and the error is marked UNCONFIRMED", err && err.code === "UNCONFIRMED", err && err.code);
  ok("…and it says the outcome is unknown", !!err && /whether it landed is unknown/i.test(err.message));
  ok("…and it warns that a retry could write a second record", !!err && /second record/i.test(err.message));
  ok("…and it is not reported as sent", !!err && !/was confirmed|has landed|recorded/i.test(err.message.replace(/nothing here claims it did/i, "")));
}

// 4. A blockhash expiry is the poll's cue, not a failure: poll misses -> UNKNOWN.
{
  let err = null;
  try {
    await settleSignature({
      sig: SIG,
      confirm: () => {
        const e = new Error("block height exceeded");
        e.name = "TransactionExpiredBlockheightExceededError";
        throw e;
      },
      poll: () => Promise.resolve(null),
      ...fast,
    });
  } catch (e) {
    err = e;
  }
  ok("expiry, poll misses -> UNKNOWN", err && err.code === "UNCONFIRMED");
}

// 5. Any other confirmation error is a real error and is not turned into "unknown".
{
  let err = null;
  try {
    await settleSignature({ sig: SIG, confirm: () => Promise.reject(new Error("rpc said no")), poll: () => null, ...fast });
  } catch (e) {
    err = e;
  }
  // A confirmation that throws and a chain that does not have the transaction is an UNKNOWN
  // outcome, not a failure: the transaction may still land, so the signature is kept and the page
  // says it does not know. The confirmation's own words are still carried in the message.
  ok("other confirm error, poll misses -> UNCONFIRMED", err && err.code === "UNCONFIRMED", err && err.code);
  ok("…and the confirmation's own words are kept", !!err && /rpc said no/.test(err.message));
  ok("…and the signature is kept", err && err.sig === SIG);
}

// 6. The wait really is a wait: with a 60 ms budget and a confirm that answers at 20 ms, it confirms.
{
  const got = await settleSignature({
    sig: SIG,
    confirm: () => new Promise((r) => setTimeout(() => r({ context: { slot: 1 }, value: { err: null } }), 20)),
    poll: () => null,
    ...fast,
  });
  ok("confirm inside the budget -> returns the signature", got === SIG);
}

console.log(`\nharness: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
