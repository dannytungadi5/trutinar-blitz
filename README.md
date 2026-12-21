# Trutinar

Trutinar turns a judgement into a record you can read back. One token's public data is put on a
card, a player rules **rug** or **real**, and that call is written to an account on Solana devnet
that anyone can open later: the ruling, the room it was made in, when the room closed, and which snapshot of
the data the room was opened with.

Devnet only. These accounts hold no money and prove nothing about mainnet.

The product in this repository was built in December 2026, between 10 and 12 December. The Blitz
work, the Ephemeral Rollup path and the program it deploys were built on 21 December, and that is
the build this README describes where the two differ.

## Who can change the program

The program is upgradeable, and the authority is named per program rather than once, because the two programs on this site do not share one. The program that writes the records of this build, `Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni`, has upgrade authority `GTvgYQsLnPnHYN1ccrxPARCbesZWhQwtQE6rv3SdZuJd`, the key that deployed it, and that key can replace the deployed logic at any time. The earlier program whose records are kept as evidence, `98zjy28piQGP7cZqgZqoS3s6WaM1xyLwGryGUAbVqzys`, has a different authority, `HznYHV9MtZ78wwKFeZwcyABkewMSYp5r5BDNqYYiTdzU`, and nothing the new program wrote sits under it. Both were read from the program accounts on devnet on 22 December 2026; read them off the accounts yourself (program, then its programData) rather than from this file, because an upgrade can change the authority. Nothing here claims the logic is immutable. What is fixed is the record: a verdict account is written once, by the program as it was deployed at that moment, and its bytes do not change afterwards. When this README says "the program" it means the version deployed at the time the record was written, and the program address and the record's own contents are what you check it against.

## How Solana is used

**The program.** One Anchor program on devnet,
`Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni`. It is the only thing that can write these
records: the accounts are owned by it, and every write goes through one of its instructions.

This build deploys its own program, because it changes the program. The Long Tail submission of 12
December ran on `98zjy28piQGP7cZqgZqoS3s6WaM1xyLwGryGUAbVqzys`, deployed on 11 December and
untouched since; nothing in this repository upgrades, deploys to, or writes to it. The program id
above is this build's own, created on 21 December for this repository and upgraded as the build
changed. It has no connection to the submitted entry: no upgrade, no deploy and no write crosses
between the two.

**The accounts it owns.**

- `Room`, 518 bytes. Host, mint, room id, mode, seat cap, state, when the window opens and closes,
  up to eight seats (each a player, a vote byte, the time, and a simulated flag), the fragility the
  card showed at open, the evidence hash of the snapshot the room was opened with, and the draw
  nonce and its proof hash.
- `Verdict`, 228 bytes. The record itself: mint, room id, mode, opened and closed times, player
  count, rug and real votes, dissent, the split in basis points, the seat votes, the fragility at
  open, the rule set version, the evidence hash, the draw proof hash, and a fixed 80 byte
  disclaimer. The pages print the byte offset each field comes from.
- `Draw`, one per room, holding the draw nonce and its proof hash.
- `Player`, the per wallet tally: rulings, correct calls, streak.
- `SessionKey`, an authorisation the program accepts for a signer other than the wallet.

**The round, in order.** `create_room` opens a room and fixes the case. `join_room` takes a seat.
`start_room` opens a sixty second window. `submit_verdict` writes a seat's vote inside it.
`close_room` closes the window. `record_result` writes the `Verdict` account. A room opened as
`mode 0` (live) with two or more seated rulings writes a public record; a room that closes with
one seat is written as `mode 1` (practice) whatever way it was opened, and the record says so.

**The draw, and why it is not a VRF.** `draw_case` writes a hash of the room and a nonce into the
room and into a `Draw` account before the window opens. The nonce is chosen by the wallet that
opens the room, and the program takes no oracle account and no callback. So the draw is a
commitment: it proves the room's hash was fixed before any vote, and it does not prove the case
was chosen at random. The case itself comes from the hour: the round's case is picked from a fixed
list of seven mints by the hour number, and the page prints that derivation so it can be checked
without trusting us. A room that never drew records `draw_nonce = 0`, and the room page says the
case was not drawn.

**The Ephemeral Rollup.** A live room runs on a MagicBlock Ephemeral Rollup: both rulings and the
close are rollup transactions, the room is then committed and handed back to this program, and the
record is written on Solana from the state the rollup wrote. `/er/` shows one such round step by
step, with the base-layer transactions as explorer links and the rollup transactions as plain text
(no public explorer indexes them).

The first build could not do this, and the reason was structural rather than a bug in the flow. The
next section says what was missing and what was added.

**Status of this build, honestly.** The rollup path is verified end to end on devnet against the
current program, after the audit fixes: one transaction delegates the room before the clock starts
(prepare, owner move and the delegation CPI together), the second seat joins on the rollup and opens
the window there, the two rulings and the close are rollup transactions, the commit and hand-back are
rollup transactions, the delegation program calls this program's callback on the base layer, and the
record is written on base from the returned room. The most recent run is the one described under
`/proof/`: room `HYcjLfDuYTHRAfKBekaSSV93sf8RZvHragF6B6ViDK3r` (room id 983055), delegated while
open, undelegated after the close, and the room came back closed with both votes. That round is the
clean one: six base-layer transactions and eight rollup transactions, none refused or failed, its
close accepted the first time it was sent, and its record `HJx2q4NSjxEKjfK1uAhCxNfwfqh4NKm7qMHLxQk4w9CJ`
written by `record_result` at base slot 535648724 with no error. Both seats in it are keypairs a
script held, and the page says so.

The delegation must be one transaction. Split across three, the room sits zeroed between the buffer
copy and the delegation CPI, and the rollup can clone that zeroed state; every later write to the
room then fails its own discriminator check with the rollup's error `3002`. That is not a rollup
quirk to work around, it is this program's delegation being unsafe in three steps, and it is why the
site sends all three instructions in one transaction.

**What the rollup could not do in the first build, and what changed.** `record_result`, the
instruction that writes the verdict account, cannot run on the rollup: it creates a new account,
and the rollup rejects a new account inside it with `Account is immutable`. It could not run on
the base layer for a delegated room either, because that instruction takes the room as an account
owned by this program, and after delegation the owner is the delegation program. The only way
back is undelegation, and the first build had no undelegation callback instruction, so a delegated
room could never come back and could never hold a record.

This build adds that callback. `process_undelegation` is the instruction the delegation program
calls on the base layer after the rollup commits the room's final state: it re-creates the room
PDA under this program and copies the committed bytes back into it. With it, the whole round runs
on the rollup and the record is written on the base layer from the state the rollup wrote:

1. the host opens the room and takes the first seat on the base layer, and writes the case-hash draw,
2. `delegate_room` hands the room to the rollup, naming the validator, while the room is still open
   and no clock is running,
3. the second seat's `join_room` is sent to the rollup, and that join fills the room and opens the
   sixty-second window there,
4. both rulings are `submit_verdict` transactions sent to the rollup,
5. `close_room` closes the window on the rollup,
6. `undelegate_room` commits and asks for the room back,
7. the callback returns the room, owned by this program, holding the rollup's votes,
8. `record_result` writes the verdict account on the base layer.

The order matters, and it is the second point that is easy to get wrong. The hand-off used to be
signed after the room was live, which meant after the window had already opened: a wallet approval
took as long as the player took to look at their phone, and that was time out of their sixty
seconds. The program now also accepts a room that is still open, from its own host, holding a seat,
so the hand-off happens before the clock. Only the host ever signs a delegation; the second seat
waits for the room to belong to the delegation program and then joins on the rollup.

One thing is easy to get wrong and is worth stating: a delegation that does not name the rollup
validator is accepted by devnet, and then every rollup transaction against that account fails. The
site names the validator the rollup reports for itself, `MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57`
on devnet, in the same instruction that delegates.

A room whose delegation does not land still runs, on the base layer, and the page says so rather
than pretending the round went through the rollup. The rollup is the path, not a claim.

**Undelegation is now a feature, not a gap.** The callback above is what makes it work; without
it the room stays owned by the delegation program for ever.

**Session keys are in the program and not used by the site.** `authorise_session` lets a wallet
authorise a second signer for a room, which would remove wallet popups inside the sixty second
window. The site does not use it: every action a visitor takes is signed in their own wallet.

**What is not on chain.** The evidence card itself is a file this site serves, not something the
chain can check. The chain holds a 32 byte hash of it, so a record can be re-read against the
snapshot it was scored on, but the bytes behind that hash are only as trustworthy as the host.

## How CoinGecko API is used

The label calls two CoinGecko endpoints, through the Pro API base `https://pro-api.coingecko.com/api/v3`
with the key in the `x-cg-pro-api-key` header. The key is a secret in the hosting environment. It
is not in this repository, not in the site, and not in any log.

- `GET /coins/solana/contract/{mint}` returns the token record for a mint and its CoinGecko id.
  That id is what the second call needs.
- `GET /coins/markets?vs_currency=usd&ids={id}&price_change_percentage=24h` returns the price,
  the market cap, the 24 hour volume and the 24 hour price change for that token.

What those fields do:

- **Market cap** is the denominator of the exit depth share: the USD needed to move the price down
  30 percent across the top pools, divided by market cap. That share is the largest weighted term
  in the label, so CoinGecko's market cap is the number the depth term is measured against.
- **Price** is printed on the card.
- **24 hour volume** is printed on the card.
- **24 hour price change** is printed on the card and is read by the flow term alongside the trade
  counts.

The label also reads three other sources, and this README names them rather than implying
CoinGecko supplies everything:

- **RugCheck** (`/v1/tokens/{mint}/report`) for the top ten holder share, which feeds the
  concentration term.
- **DexScreener** (`/latest/dex/tokens/{mint}`) for the pools, their reserves, the trade counts in
  the last hour, and the pool's own price and change.
- **The Solana RPC** for the mint and freeze authority.

**How often the payload is rebuilt.** Every two hours, on a schedule we run: the repository's
build refreshes the payload, rebuilds the pages from it, checks them against what it just wrote,
and deploys only if every step passed. The build has a guard: if a fetch fails or a read comes back
partial, nothing is written and nothing is deployed, so the previous payload stays in place rather
than being replaced with invented numbers.

**What happens when it is stale.** Every page prints the payload's fetch time and its age, so a
stale card says it is stale instead of looking current. A field that could not be read prints
`data not available` and the reason, and the label says which terms it could not score. Nothing is
filled in with a placeholder.

**Historical records read their own snapshot.** A record stores the evidence hash of the snapshot
the room was opened with, and the build archives every payload it publishes at
`/data/payloads/<hash>.json`. After later rebuilds the live payload for that mint is a different
snapshot, so a record page compares the two and, when they differ, shows the score from the
archived snapshot under the label "the snapshot this record's hash points at", with its capture
time. It never prints that number as a live reading, and it says why the two differ: the site
rebuilds on a schedule, so the live snapshot is a newer capture of the same token taken after the
record was written.

## Run it

**Where it is running.** Whichever host served this file. Every deployment prints its own
fingerprint at `/pin/` and serves the manifest that hashes to it, so the pin is checkable from
outside and does not have to be trusted from here:

```sh
curl -s https://<host>/data/pin-manifest.txt | sha256sum   # must equal the fingerprint on /pin/
```

No deployment id is hardcoded in this file. Every deployment gets a new one, so read `/pin/` on
the host you are on: it prints that build's own fingerprint. `/proof/` lists
every claim the product makes with the account behind it, and `/replay/` replays one two-seat round
from the chain step by step, including the transaction that failed.

**What is in the tree.**

- `index.html`, `app.js`, `wallet.js`, `styles.css` and the small modules next to them: the site,
  the round and the devnet signing.
- `_worker.js` and `_headers`: the only server-side code, and the response headers it has to repeat.
  The worker routes `/api/drip` (the devnet faucet), `/api/asset` (the asset document, built from the
  record it points at) and `/api/collection` (the collection index), and serves the shell for the two
  addresses that carry an id in the path.
- `data/tokens.json`: the evidence payload every card is built from.
- `data/payloads/<hash>.json`: the archive, one file per payload ever published.
- `data/inputs/<hash>.json.gz`: the exact bytes the evidence hash was taken over, so a reader can
  reproduce it with `gunzip -c <hash>.json.gz | sha256sum`. Public API responses only. Every archived
  payload has its inputs file except 19 published before the inputs were kept, so their hash cannot be
  re-derived from this tree; a record scored on one of them says so. The count moves with each payload
  refresh (one new payload per mint per run): this tree archives 236 payloads, 217 of them with
  inputs.
- `data/cases.json`: the frozen list the round's case is derived from.
- `decoders.generated.js`: the byte reader for a room and a verdict account. Generated from
  `docs/account-fields.json` by `scripts/gen-decoders.mjs`, and the build fails if the two disagree.
- `docs/account-fields.json`: the account layout itself, one field per offset, and the only copy of it.
- `vendor/web3.js`: `@solana/web3.js` 1.95.8 bundled into one file and served from this origin, so no
  page imports anything remote. It is checked in because the site has to run from a static host with
  no build step at serve time; rebuild it with `npm install && npm run build:vendor`, which reads the
  version pinned in `package.json`.
- `package.json`: the two build-time dependencies (`@solana/web3.js`, `esbuild`, both pinned exactly)
  and the scripts that rebuild the vendor bundle, the decoder and the case check.
- `scripts/`: the payload refresh, the page builder, the build checks and the clean-copy check.
- `proof/`, `er/`, `room/`, `record/`, `check/`, `how/`, `reader/`, `ledger/`: the pages.
- `replay/`: one round replayed from the chain, step by step, for a reader with no wallet.
- `programs/trutinar/`, with `Anchor.toml`, `Cargo.toml` and `Cargo.lock` at the root: the Anchor
  program source, declaring the devnet program `Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni`. Build
  it with `anchor build` (Anchor 0.31.1, Solana 2.1.21; devnet accepts SBPFv3, which needs
  `cargo build-sbf` from Agave 3.0.0 or newer). The source declares the id of the program that runs on
  devnet and its instruction interface matches what that program accepts; byte-for-byte identity with
  the deployed binary is not claimed here.
- `data/pin-manifest.txt` and `data/pin.json`: the manifest of the build this site serves, one sha256
  per file the host serves, and the fingerprint it hashes to. It lists exactly the paths the host
  publishes, so every line in it can be opened at this host. The part of this tree that is not
  published is not in it: the build scripts under `scripts/`, the test harness under `e2e/`,
  `programs/`, `Anchor.toml`, the `Cargo` files, `_headers`, `_worker.js` and the server modules the
  worker imports. The repository, not the manifest, is what pins that code. The build rewrites both
  on every run, so after a rebuild they describe the rebuild, not the served site.

**A clone does not rebuild the same bytes.** Every page that prints a number is written at build
time from a live devnet read, so the HTML in this repository and the HTML a build produces from it
differ in those numbers: room counts, payload age and the read timestamps move between one build and
the next. The code, the rules and the inputs are the same; the numbers are a reading, not a constant.

**Prerequisites.** Node 22 or newer (the scripts are ESM and use the global `fetch`). A Solana
devnet wallet in the browser, Phantom or Solflare, with devnet SOL, if you want to write a record.
`@solana/web3.js` in a `node_modules` directory for the payload refresh: the generator resolves it
from the directory it is run in, which is why this tree carries no `node_modules` of its own.

**Environment variables, by name and purpose. No values belong in this repository.**

- `COINGECKO_API_KEY`: the key for the payload refresh, sent as `x-cg-pro-api-key`.
- `DRIP_FUNDER_SECRET`: the devnet key that sends a visitor 0.03 SOL when their balance is zero
  (30,000,000 lamports, the amount in `dripapi.mjs`; the memo on chain records the same number).
- `DRIP_IP_SALT`: the salt that hashes a visitor's address for the drip's once-per-address and
  rate limits.
- `TRUTINAR_ENV`: optional path to an untracked file holding the first three, so the refresh can be
  run without editing a script. `TRUTINAR_RUNDIR`: optional working directory for the refresh.

**Build it.**

```bash
./scripts/generate-tokens.sh     # refresh the payload from CoinGecko, DexScreener, RugCheck, RPC
node scripts/prerender.mjs       # rebuild every prerendered page from that payload
node scripts/verify-build.mjs    # check the pages against what was just written
./scripts/clean-build-check.sh   # build and check a clean copy of the tree, with no leftovers
```

`./scripts/rebuild.sh` runs all four in that order and then deploys. Nothing is deployed when a
step fails, so a page cannot keep numbers from an older payload.

**Serve it locally.** The site is static apart from one function. To look at the pages:

```bash
python3 -m http.server 8788
```

Every page works that way except the drip, which needs the function. To run the whole thing, serve
this tree with any static host that can also run the routes in `_worker.js` and that lets you set
`DRIP_FUNDER_SECRET` and `DRIP_IP_SALT` in its environment. Any host that can preview a static tree
locally will do; there is nothing to install beyond that.

## Screenshots

The home page, showing the hour's case and the derivation anyone can redo:

![The home page with the hour's case and its derivation](img/screens/home-round.png)

A room with two seats taken, the draw behind it and the window running:

![A live room with two seats](img/screens/room-two-seats.png)

The proof page: one row per claim, each with the account or transaction behind it:

![The proof page](img/screens/proof.png)

One finished round replayed step by step, including the transaction that failed:

![The replay page](img/screens/replay-steps.png)

## Limits

- The program stores the score the client sends at open and does not recompute it, so a record's score is only as trustworthy as the client that wrote it; the evidence hash commits the inputs the score was computed from, and those inputs are published at `data/inputs/<hash>.json.gz`, so `gunzip -c data/inputs/<hash>.json.gz | sha256sum`
  prints the hash the record stores, on the archived payloads whose inputs this tree keeps: 217 of 236
  in this tree. The other 19 predate the archive and no inputs file exists for them. The file is gzipped
  only for size: the hash is over the uncompressed bytes.

- A verdict is a player's assessment from public data, not a finding of fact about a token, its
  team or its price.
- The label is a rule set's reading of five fields at one moment. It is not a prediction and not
  investment advice.
- A public record needs two seats. One seat writes a record marked practice, on chain.
- A record holds the vote and the time. It never holds the player's reason, and no page explains a
  vote on the player's behalf.
- Devnet only. No mainnet deployment, no real funds, nothing here to buy or sell.
- A room that nobody joins never starts, and it will not start after its hour. If it was handed to
  the rollup it holds its rent there, so the host can reclaim it: the room page offers that on an
  open room whose hour is over, the rollup hands it back, the empty account is closed, and the rent
  returns to the host. Nobody else can, because reclaim_open_room checks the signer against the
  room's host. An unclaimed room keeps its rent until its host comes back for it; nothing sweeps it.

## Licence

MIT, in [`LICENSE`](LICENSE). The devnet program, the payloads and the pages are all under it.

## Both seats are signed, and both were operated by the builder

A public room has two seats, and each seat signs its own ruling and its own close with the wallet
that holds it. Nothing in this build takes a seat on its own, so a room with one player waits: the
waiting panel says so, offers the solo practice record, and points at `/replay/`, where the round in
the entry can be read from the chain without playing one.

What that round is not: two independent people finding each other. Both seats were operated by the
builder, and the provider that signed them was supplied by the build's own harness in a headless
browser, presenting the same interface a browser wallet exposes. The wallet path is exercised end to
end and the record is real; the two seats are not two strangers, and `/proof/` and `/replay/` both
say so in their own words.

One transaction in that round was refused, and it is kept: both seats press the same close when the
window ends, only one of them can close the room, and the second seat's close was refused with error
3007 a second after the first one landed. That is the rule working, and the page that lost the race
now says so instead of reporting an error.

