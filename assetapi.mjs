// The asset's URI, served from the record itself.
//
// A Metaplex NFT only stores a name, a symbol and a URI. This endpoint is that URI: it reads the
// room and the record from devnet on every request and answers with what those two accounts say.
// Nothing is cached, nothing is stored, no number is computed here that the account does not
// already carry, and a record that has not closed has no asset to describe.
import { decodeRoom, decodeVerdict } from "./decoders.generated.js";

const DEVNET_ONLY = [
  "https://api.devnet.solana.com",
  "https://api-t.devnet.solana.com",
];
const MODE_NAMES = { 0: "public", 1: "practice", 2: "solo" };
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function rpcUrls(env) {
  return [env.SOLANA_RPC_URL, ...DEVNET_ONLY].filter((u) => u && /devnet/i.test(u));
}

async function rpc(env, method, params) {
  let last = null;
  for (const url of rpcUrls(env)) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (!res.ok) { last = `${url} answered ${res.status}`; continue; }
      const body = await res.json();
      if (body.error) { last = `${url} said ${body.error.message}`; continue; }
      return body.result;
    } catch (e) {
      last = `${url} failed: ${e.message}`;
    }
  }
  throw new Error(`no devnet endpoint answered (${last})`);
}

function b58(input) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  // decodeVerdict hands back some hashes as hex strings and some as byte arrays.
  const bytes = typeof input === "string"
    ? Uint8Array.from(input.replace(/^0x/, "").match(/../g) || [], (h) => parseInt(h, 16))
    : input;
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(Number(b) & 0xff);
  let out = "";
  while (n > 0n) { out = A[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = "1" + out; }
  return out;
}

// The program has written verdict accounts in two lengths: 228 bytes now, and 212 before the
// disclaimer grew and the bump byte was added. The shorter account carries the same fields at the
// same offsets, so it is padded to 228 and decoded rather than refused, and the document says
// which length it came from. Checked against all three 212-byte accounts on devnet: mint, room id,
// votes, split and evidence hash each land where the current layout puts them, the votes sum to
// the seat count, and the evidence hash matches the room account's own field. The record reader on
// this site decodes the same way (record.js), so the button and the reader now agree.
function decodeVerdictAny(bytes) {
  if (bytes.length === 212) {
    const padded = new Uint8Array(228);
    padded.set(bytes);
    return { ...decodeVerdict(padded), short_layout: true, bytes: 212 };
  }
  return decodeVerdict(bytes);
}

const iso = (sec) => (sec ? new Date(Number(sec) * 1000).toISOString() : null);

function verdictLabel(v) {
  // The same field the site uses for a tie: split_bps. A room with one seat did not rule, but the
  // seat's vote is still on the record, so the label says practice rather than "nothing recorded".
  if (v.player_count < 2) return "practice";
  if (v.split_bps >= 5000) return "split";
  return v.real_votes > v.rug_votes ? "real" : "rug";
}

export async function handleAsset(request, env) {
  const url = new URL(request.url);
  const origin = `${url.protocol}//${url.host}`;

  if (url.searchParams.has("collection")) {
    return json({
      name: "Trutinar rulings",
      symbol: "TRUT",
      description:
        "One collection for the ruling assets this site mints on Solana devnet. Each asset in it points at one closed record on chain. " +
        "Devnet only: these are worth nothing, and nothing here is a claim about a token, a price or a return.",
      image: `${origin}/seal.svg`,
      external_url: `${origin}/proof/`,
      properties: { files: [{ uri: `${origin}/seal.svg`, type: "image/svg+xml" }], category: "image" },
    });
  }

  const room = url.searchParams.get("room") || "";
  const record = url.searchParams.get("record") || "";
  if (!B58.test(room) || !B58.test(record)) {
    return json({ error: "the asset needs a room address and a record address, both base58" }, 400);
  }

  let accounts;
  try {
    accounts = await rpc(env, "getMultipleAccounts", [[room, record], { encoding: "base64", commitment: "confirmed" }]);
  } catch (e) {
    return json({ error: `the chain could not be read: ${e.message}` }, 503);
  }
  const value = (accounts && accounts.value) || [];
  const roomData = value[0] ? Uint8Array.from(atob(value[0].data[0]), (c) => c.charCodeAt(0)) : null;
  const recData = value[1] ? Uint8Array.from(atob(value[1].data[0]), (c) => c.charCodeAt(0)) : null;
  if (!roomData) return json({ error: `there is no account at the room address ${room} on devnet` }, 404);
  if (!recData) return json({ error: `there is no record at ${record} on devnet` }, 404);

  let roomFacts, rec;
  try {
    roomFacts = decodeRoom(roomData);
    rec = decodeVerdictAny(recData);
  } catch (e) {
    return json({ error: `an account did not decode: ${e.message}` }, 502);
  }

  // The asset names both accounts, so they have to belong to each other. A record carries the room
  // id and the mint it was written for; passing one record with a different room's address used to
  // build a document naming both, which is a document about nothing. Refuse it instead.
  if (String(roomFacts.room_id) !== String(rec.room_id) || roomFacts.mint !== rec.mint) {
    return json(
      {
        error:
          "that record was not written by that room, so nothing is described. " +
          `The record names room ${rec.room_id} on mint ${rec.mint}; the room account given is room ${roomFacts.room_id} on mint ${roomFacts.mint}.`,
        room,
        record,
      },
      409
    );
  }

  const label = verdictLabel(rec);
  // A record written by one seat is a practice record: that player's own ruling, unopposed. It can
  // be minted like any other closed record, and the asset says so in its own words instead of
  // borrowing the word public. A room with no seat at all has no record to point at.
  const practice = rec.player_count < 2;
  if (rec.player_count < 1) {
    return json({ error: "this room holds no seat, so there is no record to point an asset at.", record, room }, 409);
  }

  return json({
    name: practice ? "Trutinar practice record" : "Trutinar ruling",
    symbol: "TRUT",
    description:
      (practice
        ? `A devnet asset pointing at one closed practice record, not a copy of it. One seat wrote this record and no second seat ruled on it, so it is practice, not a public record. That seat's vote is recorded on chain: ${rec.rug_votes} rug, ${rec.real_votes} real, ${rec.split_bps} basis points split. `
        : `A devnet asset pointing at one closed record, not a copy of it. `) +
      `The record is ${record}; the room is ${room}. ` +
      (practice ? `` : `Recorded verdict: ${label}. `) +
      `Closed ${iso(rec.closed_at)}. Room mode: ${MODE_NAMES[rec.mode] ?? `mode ${rec.mode}`}. ` +
      (rec.short_layout
        ? `This record was written in the program's earlier 212-byte layout, before the disclaimer grew: its fields are read at the same offsets, and its disclaimer is the shorter one it was written with. `
        : ``) +
      `Every number below is read from those two accounts when this document is requested. ` +
      `Devnet only: worth nothing, and not a claim about any token.`,
    image: `${origin}/seal.svg`,
    external_url: `${origin}/record/?addr=${record}`,
    attributes: [
      { trait_type: "verdict", value: label },
      { trait_type: "record", value: practice ? "practice" : "public" },
      { trait_type: "seats", value: rec.player_count },
      { trait_type: "rug votes", value: rec.rug_votes },
      { trait_type: "real votes", value: rec.real_votes },
      { trait_type: "split, basis points", value: rec.split_bps },
      { trait_type: "fragility at open, tenths", value: rec.fragility_at_open },
      { trait_type: "rule set version byte", value: rec.rule_set_version },
      { trait_type: "room mode", value: MODE_NAMES[rec.mode] ?? `mode ${rec.mode}` },
      { trait_type: "closed at", value: iso(rec.closed_at) || "not closed" },
      { trait_type: "record", value: record },
      { trait_type: "room", value: room },
      { trait_type: "record layout", value: rec.short_layout ? "212-byte, earlier" : "228-byte, current" },
      { trait_type: "network", value: "devnet" },
    ],
    properties: {
      files: [{ uri: `${origin}/seal.svg`, type: "image/svg+xml" }],
      category: "image",
      record,
      room,
      evidence_hash: b58(rec.evidence_hash || new Uint8Array(32)),
    },
  });
}
