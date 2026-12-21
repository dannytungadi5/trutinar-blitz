// The ruling asset: a Metaplex Token Metadata NFT that points at the record already on chain.
//
// It is a pointer, not a copy. The mint holds a name, a symbol and a URI; the URI is served by
// this deploy from the same on-chain account the page reads, so the numbers in the asset are
// the numbers in the record. Nothing here recomputes a score or invents a stat.
//
// This file is a pure instruction builder: no RPC, no wallet, no browser globals. The page
// passes the vendored web3 in, and scripts/mint-devnet.mjs passes the same bundle, so the
// bytes a player signs are the bytes the harness ran.
export const METAPLEX_PROGRAM = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";
export const MINT_SPACE = 82; // an SPL mint account
// One collection for every ruling asset this site mints. It is a devnet NFT minted from the
// project's own devnet key; membership is recorded in each asset's collection field.
export const COLLECTION_MINT = "9JdTXLCsH7XS399AvnRw8ubUpH2NEtXoXpMBqcU9FJbp";
// ^ the collection NFT, minted on devnet by `scripts/mint-devnet.mjs collection`. On devnet its
// mint authority and its metadata update authority are both 4PiRTxnSMpdNG2wRfHBHSriAmwo7wcka44btjmyiGACC
// (read from the cluster, not from this comment), so this build does not hold the key that could
// verify an asset into the collection. Membership is recorded with verified = false for that reason.

const enc = (s) => new TextEncoder().encode(s);
const u16 = (n) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; };
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; };
const cat = (...parts) => {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const borshString = (s) => { const b = enc(s); return cat(u32(b.length), b); };
const option = (inner) => (inner ? cat(new Uint8Array([1]), inner) : new Uint8Array([0]));

/** The Metaplex DataV2 struct, exactly as the program's Borsh layout expects it. */
export function dataV2({ name, symbol, uri, collectionKey, sellerFeeBasisPoints = 0 }) {
  if (enc(name).length > 32) throw new Error("the asset name is longer than the 32 bytes the metadata program allows");
  if (enc(symbol).length > 10) throw new Error("the asset symbol is longer than the 10 bytes the metadata program allows");
  return cat(
    borshString(name),
    borshString(symbol),
    borshString(uri),
    u16(sellerFeeBasisPoints),
    option(null), // creators: none. The record already names the wallets that ruled.
    option(collectionKey ? cat(new Uint8Array([0]), collectionKey) : null), // verified = 0: see README note
    option(null) // uses
  );
}

export function metadataAddress(web3, mint) {
  const { PublicKey } = web3;
  return PublicKey.findProgramAddressSync(
    [enc("metadata"), new PublicKey(METAPLEX_PROGRAM).toBuffer(), new PublicKey(mint).toBuffer()],
    new PublicKey(METAPLEX_PROGRAM)
  )[0];
}

export function editionAddress(web3, mint) {
  const { PublicKey } = web3;
  return PublicKey.findProgramAddressSync(
    [enc("metadata"), new PublicKey(METAPLEX_PROGRAM).toBuffer(), new PublicKey(mint).toBuffer(), enc("edition")],
    new PublicKey(METAPLEX_PROGRAM)
  )[0];
}

export function associatedAddress(web3, owner, mint) {
  const { PublicKey } = web3;
  return PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBuffer(), new PublicKey(TOKEN_PROGRAM).toBuffer(), new PublicKey(mint).toBuffer()],
    new PublicKey(ATA_PROGRAM)
  )[0];
}

/**
 * Every instruction a player signs to turn a closed record into an asset in their own wallet.
 * One token, decimals 0, supply 1, mint authority gone at the end (the master edition takes it),
 * so no second copy can be minted later.
 */
export function buildAssetInstructions(web3, { player, mint, rentLamports, name, symbol, uri, collection }) {
  const { PublicKey, SystemProgram, TransactionInstruction } = web3;
  const me = new PublicKey(player);
  const mintKey = new PublicKey(mint);
  const token = new PublicKey(TOKEN_PROGRAM);
  const metaplex = new PublicKey(METAPLEX_PROGRAM);
  const metadata = metadataAddress(web3, mintKey);
  const edition = editionAddress(web3, mintKey);
  const ata = associatedAddress(web3, me, mintKey);
  // Uint8Array, never Node's Buffer: this module is served to the browser, where Buffer does not
  // exist. Every builder above already returns a Uint8Array, so the cast is the whole change.
  const asBytes = (data) => (data instanceof Uint8Array ? data : Uint8Array.from(data));
  const ix = (programId, keys, data) => new TransactionInstruction({ programId: new PublicKey(programId), keys, data: asBytes(data) });
  const out = [];

  // 1. the mint account, owned by the token program from the first instruction that touches it
  out.push(SystemProgram.createAccount({
    fromPubkey: me,
    newAccountPubkey: mintKey,
    lamports: rentLamports,
    space: MINT_SPACE,
    programId: token,
  }));
  // 2. decimals 0, the player is the temporary mint authority. The freeze authority is the player
  // too, because the metadata program refuses to make a master edition for a mint without one
  // ("Cannot create NFT with no Freeze Authority", custom program error 0x82, seen on devnet).
  out.push(ix(TOKEN_PROGRAM, [{ pubkey: mintKey, isSigner: false, isWritable: true }],
    cat(new Uint8Array([20]), new Uint8Array([0]), me.toBuffer(), new Uint8Array([1]), me.toBuffer())));
  // 3. the token account that holds it, created if it is not there yet
  out.push(ix(ATA_PROGRAM, [
    { pubkey: me, isSigner: true, isWritable: true },
    { pubkey: ata, isSigner: false, isWritable: true },
    { pubkey: me, isSigner: false, isWritable: false },
    { pubkey: mintKey, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: token, isSigner: false, isWritable: false },
  ], new Uint8Array([1])));
  // 4. exactly one unit, ever
  out.push(ix(TOKEN_PROGRAM, [
    { pubkey: mintKey, isSigner: false, isWritable: true },
    { pubkey: ata, isSigner: false, isWritable: true },
    { pubkey: me, isSigner: true, isWritable: false },
  ], cat(new Uint8Array([7]), u64(1))));
  // 5. the metadata: name, symbol, and the URI that serves the record
  out.push(ix(METAPLEX_PROGRAM, [
    { pubkey: metadata, isSigner: false, isWritable: true },
    { pubkey: mintKey, isSigner: false, isWritable: false },
    { pubkey: me, isSigner: true, isWritable: false },
    { pubkey: me, isSigner: true, isWritable: true },
    { pubkey: me, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: new PublicKey(RENT_SYSVAR), isSigner: false, isWritable: false },
  ], cat(new Uint8Array([33]), dataV2({ name, symbol, uri, collectionKey: collection ? new PublicKey(collection).toBuffer() : null }), new Uint8Array([0]), new Uint8Array([0]))));
  // 6. the master edition: supply is fixed at one and the mint authority moves to the edition
  out.push(ix(METAPLEX_PROGRAM, [
    { pubkey: edition, isSigner: false, isWritable: true },
    { pubkey: mintKey, isSigner: false, isWritable: true },
    { pubkey: me, isSigner: true, isWritable: false },
    { pubkey: me, isSigner: true, isWritable: false },
    { pubkey: me, isSigner: true, isWritable: true },
    { pubkey: metadata, isSigner: false, isWritable: true },
    { pubkey: token, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: new PublicKey(RENT_SYSVAR), isSigner: false, isWritable: false },
  ], cat(new Uint8Array([17]), new Uint8Array([0]))));
  return out;
}

/** What a ruling asset says it is, in the words the record supports. */
export function assetCopy({ record, room, verdictLabel, closedAt, modeName }) {
  return {
    name: "Trutinar ruling",
    symbol: "TRUT",
    description:
      `A devnet asset pointing at one closed record, not a copy of it. ` +
      `The record is ${record}; the room is ${room}. ` +
      `Recorded verdict: ${verdictLabel}. Closed ${closedAt}. Room mode: ${modeName}. ` +
      `The asset's URI is served from the same on-chain account the record page reads, so its ` +
      `numbers are that account's numbers. Devnet only: worth nothing, and not a claim about any token.`,
  };
}
