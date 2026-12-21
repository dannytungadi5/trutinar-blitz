// Every ruling asset in the collection, read from the token metadata program on devnet.
//
// There is no index and no database: the metadata program holds one account per mint, and each
// ruling asset names the collection in its own account. This asks the chain for exactly those
// accounts (dataSize plus a memcmp on the collection key) and decodes the fields it needs. If the
// chain cannot be read, it says so instead of showing an empty collection.
const META = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const COLLECTION = "9JdTXLCsH7XS399AvnRw8ubUpH2NEtXoXpMBqcU9FJbp";
const META_SIZE = 607;
// getProgramAccounts is refused by some public endpoints and by some networks, so this asks
// several devnet endpoints in turn and reports every refusal if none answers.
const DEVNET_ONLY = [
  "https://devnet.rpcpool.com",
  "https://api.devnet.solana.com",
  "https://api-t.devnet.solana.com",
];

const json = (body, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

// An endpoint URL can carry an API key in its query string, so nothing that leaves this worker
// ever prints one: only the host.
const safe = (url) => { try { return new URL(url).host; } catch { return "an endpoint"; } };

async function rpc(env, method, params) {
  const errors = [];
  for (const url of [env.SOLANA_RPC_URL, ...DEVNET_ONLY].filter((u) => u && /devnet/i.test(u))) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (!res.ok) { errors.push(`${safe(url)} answered ${res.status}`); continue; }
      const body = await res.json();
      if (body.error) { errors.push(`${safe(url)} said ${body.error.message}`); continue; }
      return body.result;
    } catch (e) {
      errors.push(`${safe(url)} failed: ${e.message}`);
    }
  }
  throw new Error(errors.join("; "));
}

function b58(bytes) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(Number(b) & 0xff);
  let out = "";
  while (n > 0n) { out = A[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = "1" + out; }
  return out;
}

// Each string is a u32 followed by a fixed-width field (32, 10, 200). The u32 is the field's
// width, not the string's length, so the value is the field with its zero padding trimmed.
function field(data, at, width) {
  return new TextDecoder().decode(data.slice(at + 4, at + 4 + width)).replace(/\u0000+$/, "");
}

async function fromDas(env) {
  // The configured endpoint indexes token metadata (DAS). This asks it for the assets grouped under
  // this collection, which is the only index that answers for an unverified membership too.
  const url = env.SOLANA_RPC_URL;
  if (!url) throw new Error("no configured endpoint");
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "searchAssets",
      params: { grouping: ["collection", COLLECTION], page: 1, limit: 100 },
    }),
  });
  if (!res.ok) throw new Error(`answered ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(body.error.message);
  const items = (body.result && body.result.items) || [];
  // The index is asked for one collection, and its answer is used only for what it actually says.
  // When it answers with items that carry no grouping for this collection (a plain RPC host
  // answers searchAssets that way), membership is reported as null rather than false: "not
  // reported" is a different fact from "does not name the collection", and only the metadata
  // account itself settles the second one.
  return items.map((it) => {
    const grouping = (it.grouping || []).find((g) => g.group_key === "collection" && g.group_value === COLLECTION);
    const uri = (it.content && it.content.json_uri) || "";
    const q = uri.includes("?") ? new URLSearchParams(uri.split("?")[1]) : new URLSearchParams();
    return {
      mint: it.id,
      name: (it.content && it.content.metadata && it.content.metadata.name) || "",
      symbol: (it.content && it.content.metadata && it.content.metadata.symbol) || "",
      uri,
      verified: grouping ? !!grouping.verified : null,
      names_collection: grouping ? true : null,
      membership_note: grouping ? null : "the index answered without a grouping for this collection",
      room: q.get("room"),
      record: q.get("record"),
    };
  });
}

export async function handleCollection(request, env) {
  const origin = new URL(request.url).origin;
  let assets = null;
  try {
    assets = await fromDas(env);
  } catch (e) {
    console.error("collection index read failed", e && e.message);
    try {
      const accounts = await rpc(env, "getProgramAccounts", [
        META,
        { encoding: "base64", filters: [{ dataSize: META_SIZE }, { memcmp: { offset: 330, bytes: COLLECTION } }] },
      ]);
      assets = (accounts || []).map((row) => {
        const data = Uint8Array.from(atob(row.account.data[0]), (c) => c.charCodeAt(0));
        return decodeAccount(data);
      });
    } catch (e2) {
      console.error("collection program read failed", e2 && e2.message);
      return json({ error: "the collection could not be read from devnet just now" }, 503);
    }
  }
  const out = assets
    .map((a) => ({
      ...a,
      explorer: `https://explorer.solana.com/address/${a.mint}?cluster=devnet`,
    }))
    .sort((x, y) => (x.mint < y.mint ? -1 : 1));
  return json({
    collection: COLLECTION,
    collection_explorer: `https://explorer.solana.com/address/${COLLECTION}?cluster=devnet`,
    network: "devnet",
    read_at: new Date().toISOString(),
    count: out.length,
    assets: out,
  });
}

function decodeAccount(data) {
  const mint = b58(data.slice(33, 65));
  const uri = field(data, 115, 200);
  const q = uri.includes("?") ? new URLSearchParams(uri.split("?")[1]) : new URLSearchParams();
  const key = COLLECTION;
  let at = -1;
  const bytes = Uint8Array.from(atob(b58ToBase64(key)), (c) => c.charCodeAt(0));
  for (let i = 0; i + 32 <= data.length; i++) {
    let same = true;
    for (let k = 0; k < 32; k++) if (data[i + k] !== bytes[k]) { same = false; break; }
    if (same) { at = i; break; }
  }
  return {
    mint,
    name: field(data, 65, 32),
    symbol: field(data, 101, 10),
    uri,
    verified: at > 0 ? data[at - 1] === 1 : false,
    names_collection: at > 0,
    room: q.get("room"),
    record: q.get("record"),
  };
}

function b58ToBase64(str) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of str) n = n * 58n + BigInt(A.indexOf(ch));
  const out = [];
  while (n > 0n) { out.push(Number(n & 0xffn)); n >>= 8n; }
  out.reverse();
  const bytes = [...new Array(32 - out.length).fill(0), ...out];
  return btoa(String.fromCharCode(...bytes));
}
