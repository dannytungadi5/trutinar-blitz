//! Trutinar account state, byte for byte as build contract v1 lays it out.
//! Room is 510 bytes of data plus the 8 byte discriminator = 518.
//! Verdict is 220 bytes of data plus the 8 byte discriminator = 228.

use anchor_lang::prelude::*;

pub const ROOM_SEED: &[u8] = b"room";
pub const VERDICT_SEED: &[u8] = b"verdict";
pub const DRAW_SEED: &[u8] = b"draw";
pub const PLAYER_SEED: &[u8] = b"player";
pub const SESSION_SEED: &[u8] = b"session";

pub const MAX_SEATS: usize = 8;
pub const EVIDENCE_HASH_LEN: usize = 32;
pub const DISCLAIMER_LEN: usize = 80;
pub const WINDOW_SECONDS: i64 = 60;
pub const CLOSE_GRACE_SECONDS: i64 = 5;
pub const RULE_SET_VERSION: u8 = 1;

pub const MODE_LIVE: u8 = 0;
pub const MODE_PRACTICE: u8 = 1;
pub const MODE_SOLO: u8 = 2;

pub const STATE_OPEN: u8 = 0;
pub const STATE_LIVE: u8 = 1;
pub const STATE_CLOSING: u8 = 2;
pub const STATE_RECORDED: u8 = 3;

pub const VOTE_EMPTY: u8 = 0;
pub const VOTE_RUG: u8 = 1;
pub const VOTE_REAL: u8 = 2;

pub const DISCLAIMER_TEXT: &str =
    "This is a player's assessment from public data, not a finding of fact.";

/// Fixed 80 byte disclaimer, zero padded, so the verdict account layout never
/// moves and a reader always finds the words in the same place.
pub fn disclaimer_bytes() -> [u8; DISCLAIMER_LEN] {
    let mut out = [0u8; DISCLAIMER_LEN];
    let text = DISCLAIMER_TEXT.as_bytes();
    let n = if text.len() < DISCLAIMER_LEN { text.len() } else { DISCLAIMER_LEN };
    out[..n].copy_from_slice(&text[..n]);
    out
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Seat {
    pub player: Pubkey,
    pub verdict: u8,
    pub submitted_at: i64,
    pub simulated: u8,
}

impl Seat {
    pub const LEN: usize = 32 + 1 + 8 + 1;
}

#[account]
pub struct Room {
    pub host: Pubkey,
    pub mint: Pubkey,
    pub room_id: u64,
    pub mode: u8,
    pub seat_cap: u8,
    pub state: u8,
    pub opened_at: i64,
    pub window_start: i64,
    pub window_end: i64,
    pub seats: [Seat; MAX_SEATS],
    pub fragility_at_open: u16,
    pub evidence_hash: [u8; EVIDENCE_HASH_LEN],
    pub draw_nonce: u64,
    pub draw_proof_hash: [u8; EVIDENCE_HASH_LEN],
    pub bump: u8,
}

impl Room {
    pub const SPACE: usize = 8 + 32 + 32 + 8 + 1 + 1 + 1 + 8 + 8 + 8
        + Seat::LEN * MAX_SEATS + 2 + EVIDENCE_HASH_LEN + 8 + EVIDENCE_HASH_LEN + 1;

    pub fn seat_of(&self, player: &Pubkey) -> Option<usize> {
        let mut found = None;
        for i in 0..MAX_SEATS {
            if self.seats[i].player == *player {
                found = Some(i);
            }
        }
        found
    }

    pub fn seat_count(&self) -> u8 {
        let mut n = 0u8;
        for i in 0..MAX_SEATS {
            if self.seats[i].player != Pubkey::default() {
                n += 1;
            }
        }
        n
    }
}

#[account]
pub struct Verdict {
    pub mint: Pubkey,
    pub room_id: u64,
    pub mode: u8,
    pub opened_at: i64,
    pub closed_at: i64,
    pub player_count: u8,
    pub rug_votes: u8,
    pub real_votes: u8,
    pub dissent: u8,
    pub split_bps: u16,
    pub seats: [u8; MAX_SEATS],
    pub simulated_seats: u8,
    pub fragility_at_open: u16,
    pub rule_set_version: u8,
    pub evidence_hash: [u8; EVIDENCE_HASH_LEN],
    pub draw_proof_hash: [u8; EVIDENCE_HASH_LEN],
    pub disclaimer: [u8; DISCLAIMER_LEN],
    pub bump: u8,
}

impl Verdict {
    pub const SPACE: usize = 8 + 32 + 8 + 1 + 8 + 8 + 1 + 1 + 1 + 1 + 2 + MAX_SEATS
        + 1 + 2 + 1 + EVIDENCE_HASH_LEN + EVIDENCE_HASH_LEN + DISCLAIMER_LEN + 1;
}

/// The draw request for one room. The proof hash is a commitment to the nonce
/// and the room until the VRF callback lands, so the case is fixed before the
/// window opens rather than after.
#[account]
pub struct Draw {
    pub room: Pubkey,
    pub nonce: u64,
    pub proof_hash: [u8; EVIDENCE_HASH_LEN],
    pub requested_at: i64,
    pub consumed: u8,
    pub bump: u8,
}

impl Draw {
    pub const SPACE: usize = 8 + 32 + 8 + EVIDENCE_HASH_LEN + 8 + 1 + 1;
}

#[account]
pub struct Player {
    pub authority: Pubkey,
    pub rating: u16,
    pub rulings: u32,
    pub correct: u32,
    pub streak: u32,
    pub best_streak: u32,
    pub created_at: i64,
    pub last_ruling_at: i64,
    pub bump: u8,
}

impl Player {
    pub const SPACE: usize = 8 + 32 + 2 + 4 + 4 + 4 + 4 + 8 + 8 + 1;
}

/// One session key per wallet, authorised once, so a 60 second window has no
/// wallet popups.
#[account]
pub struct SessionKey {
    pub authority: Pubkey,
    pub signer: Pubkey,
    pub room: Pubkey,
    pub expires_at: i64,
    pub created_at: i64,
    pub bump: u8,
}

impl SessionKey {
    pub const SPACE: usize = 8 + 32 + 32 + 32 + 8 + 8 + 1;
}
