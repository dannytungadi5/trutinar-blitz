// Proof that the retry the page depends on is the retry in wallet.js, and that it retries the
// failures devnet actually produced tonight (a 429, "failed to get info about account") while it
// still refuses a program error on the first attempt.
//
// The helper is cut out of wallet.js itself, not retyped here, so this test cannot pass against a
// copy that has drifted from the page.
import { readFileSync } from "node:fs";
import assert from "node:assert";

const src = readFileSync(new URL("../wallet.js", import.meta.url), "utf8");

function cut(name) {
  const start = src.indexOf(`const ${name} =`) >= 0 ? src.indexOf(`const ${name} =`) : src.indexOf(`async function ${name}`);
  assert.ok(start >= 0, `${name} is not in wallet.js`);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} has no end`);
  return src.slice(start, end + 3);
}

const RETRYABLE_SRC = cut("RETRYABLE");
const RETRY_SRC = cut("withRetry");

let sleeps = [];
const wait = async (ms) => { sleeps.push(ms); };
const { withRetry, RETRYABLE } = new Function(
  "wait",
  `${RETRYABLE_SRC}\n${RETRY_SRC}\nreturn { withRetry, RETRYABLE };`
)(wait);

const rpcLoadError = () => Object.assign(new Error("failed to get info about account 4vJ9: 429 Too Many Requests"), {});
const programError = () => Object.assign(new Error("custom program error: 0x7d6"), { logs: ["Program log: Error: room not closing"] });

// 1. Two transient failures then the value: the read succeeds, and it took three calls.
{
  sleeps = [];
  let calls = 0;
  const value = await withRetry(async () => { calls++; if (calls < 3) throw rpcLoadError(); return "account-bytes"; }, "account");
  assert.equal(value, "account-bytes", "a read that recovers must return the value");
  assert.equal(calls, 3, `expected 3 attempts, got ${calls}`);
  assert.deepEqual(sleeps, [500, 1000], `expected widening waits from the file's own defaults, got ${JSON.stringify(sleeps)}`);
  console.log("1 ok  read recovered on attempt 3, waits", JSON.stringify(sleeps));
}

// 2. A load failure that never clears is still reported, after exactly three attempts.
{
  sleeps = [];
  let calls = 0;
  await assert.rejects(
    () => withRetry(async () => { calls++; throw rpcLoadError(); }, "account"),
    /429/,
    "three failures must surface the error"
  );
  assert.equal(calls, 5, `expected the file's default 5 attempts, got ${calls}`);
  console.log("2 ok  persistent 429 surfaced after", calls, "attempts, waits", JSON.stringify(sleeps));
}

// 3. A program error is never retried: retrying a refusal only spends the round's seconds.
{
  sleeps = [];
  let calls = 0;
  await assert.rejects(
    () => withRetry(async () => { calls++; throw programError(); }, "write"),
    /0x7d6/
  );
  assert.equal(calls, 1, `a program error must not be retried, got ${calls} attempts`);
  assert.deepEqual(sleeps, [], "a program error must not sleep");
  console.log("3 ok  program error 0x7d6 thrown on attempt 1, no wait");
}

// 4. The wiring: the calls the round actually makes are the ones behind the retry.
{
  const expect = [
    [/await withRetry\(\(\) => c\.getAccountInfo\(/g, 7, "base account reads"],
    [/await withRetry\(\(\) => conn\.getAccountInfo\(/g, 7, "rollup/other account reads"],
    [/withRetry\(\(\) => c\.sendRawTransaction\(/g, 4, "transaction sends"],
    [/withRetry\(\(\) => c\.getLatestBlockhash\(/g, 2, "blockhashes"],
    [/withRetry\(\(\) => c\.getBalance\(/g, 1, "balance reads"],
    [/withRetry\(\(\) => c\.getMinimumBalanceForRentExemption\(/g, 1, "rent exemption read"],
  ];
  for (const [re, n, what] of expect) {
    const got = (src.match(re) || []).length;
    assert.equal(got, n, `${what}: expected ${n} wrapped call sites, found ${got}`);
    console.log(`4 ok  ${what}: ${got} call sites wrapped`);
  }
  const unwrapped = (src.match(/await (?:c|conn)\.(?:getAccountInfo|getBalance|getLatestBlockhash|sendRawTransaction)\(/g) || []).length;
  assert.equal(unwrapped, 0, `there are still ${unwrapped} unwrapped read/send call sites`);
  console.log("4 ok  no unwrapped read or send call site left in wallet.js");
}

// 5. The delegation step itself is retried, not only the reads inside it: tonight a single read
// that failed five times ended a whole round before the room was ever handed to the rollup.
{
  const body = src.slice(src.indexOf("export async function delegateRoom"), src.indexOf("export async function", src.indexOf("export async function delegateRoom") + 10));
  assert.ok(/for \(let attempt = 1; attempt <= 3; attempt\+\+\)/.test(body), "delegateRoom has no retry loop");
  assert.ok(/retry: hand the room to the rollup \(attempt/.test(body), "the retry loop never says it is retrying");
  assert.ok(/roomOwnerOnBase\(mint, roomId\)/.test(body), "the retry loop does not ask the base layer who owns the room");
  assert.ok(/0x7d0\|ConstraintMut/.test(body), "the retry loop does not accept the delegation program's own refusal as retryable");
  console.log("5 ok  delegateRoom retries the whole hand-off, re-reads the owner, accepts 0x7d0");
}

console.log("retry: all checks passed");
