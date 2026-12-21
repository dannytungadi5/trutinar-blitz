//! Trutinar program, build contract v1.
//!
//! The room lifecycle (`create_room`, `join_room`, `start_room`,
//! `submit_verdict`, `close_room`, `record_result`), the case draw
//! (`draw_case`), the case file (`init_player`), and the session key that keeps
//! a 60 second window free of wallet popups (`authorise_session`).
//!
//! Three rules shape the whole thing. A record belongs to the room that made it,
//! so `close_room` and `record_result` take a signer and accept only the host or
//! a wallet holding a seat in that room: a stranger's wallet can no longer pick
//! the fragility and the evidence hash that end up in the record. A practice
//! room is one player, so `join_room` refuses a second real wallet in mode 1
//! while the simulated seats stay open. And a record must never be corrupted by
//! a race, so `record_result` is idempotent: once the verdict account holds a
//! record, calling it again succeeds and changes nothing.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::hash::hash;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke;

pub mod state;

use state::*;

declare_id!("Bf7XB2MBKSEDGVJhs5P5orAiTQRw2twAPuH3r5Q48Mni");

/// The delegation program on devnet and mainnet.
pub const DELEGATION_PROGRAM_ID: Pubkey = pubkey!("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
/// Buffer PDA the delegation program reads the account from, seeded under us.
pub const DELEGATION_BUFFER_SEED: &[u8] = b"buffer";
/// Buffer the delegation program leaves the committed bytes in for the callback.
pub const UNDELEGATE_BUFFER_SEED: &[u8] = b"undelegate-buffer";
/// The rollup this program delegates to. Pinned, because a delegation that names
/// an unexpected validator hands the room to a cluster we did not choose.
pub const ER_VALIDATOR: Pubkey = pubkey!("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
/// The magic program and its context account, where commits are scheduled.
pub const MAGIC_PROGRAM_ID: Pubkey = pubkey!("Magic11111111111111111111111111111111111111");
pub const MAGIC_CONTEXT_ID: Pubkey = pubkey!("MagicContext1111111111111111111111111111111");
/// Bincode index of the magic program instructions we use.
const MAGIC_SCHEDULE_COMMIT: u32 = 1;
const MAGIC_SCHEDULE_COMMIT_AND_UNDELEGATE: u32 = 2;
const MAGIC_SCHEDULE_INTENT_BUNDLE: u32 = 11;

#[program]
pub mod trutinar {
    use super::*;

    /// Open the caller's case file.
    pub fn init_player(ctx: Context<InitPlayer>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let player = &mut ctx.accounts.player;
        player.authority = ctx.accounts.authority.key();
        player.rating = 1_200;
        player.rulings = 0;
        player.correct = 0;
        player.streak = 0;
        player.best_streak = 0;
        player.created_at = now;
        player.last_ruling_at = 0;
        player.bump = ctx.bumps.player;
        emit!(PlayerInitialised { player: player.key(), authority: player.authority, created_at: now });
        Ok(())
    }

    /// Authorise a session key for one wallet in one room (contract 5.1).
    pub fn authorise_session(ctx: Context<AuthoriseSession>, expires_at: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(expires_at > now, TrutinarError::SessionExpired);
        let session = &mut ctx.accounts.session;
        session.authority = ctx.accounts.authority.key();
        session.signer = ctx.accounts.session_signer.key();
        session.room = ctx.accounts.room.key();
        session.expires_at = expires_at;
        session.created_at = now;
        session.bump = ctx.bumps.session;
        emit!(SessionAuthorised {
            authority: session.authority,
            signer: session.signer,
            room: session.room,
            expires_at,
        });
        Ok(())
    }

    /// Create a room. `mint` is an argument because the room PDA is seeded with
    /// it; see the build report for why the contract's argument list cannot be
    /// used literally.
    pub fn create_room(
        ctx: Context<CreateRoom>,
        room_id: u64,
        mint: Pubkey,
        seat_cap: u8,
        mode: u8,
        fragility_at_open: u16,
        evidence_hash: [u8; EVIDENCE_HASH_LEN],
    ) -> Result<()> {
        // The evidence is bound when the room opens. A zero hash is a missing
        // one and is refused, so a client cannot silently store nothing.
        require!(evidence_hash != [0u8; EVIDENCE_HASH_LEN], TrutinarError::EvidenceMissing);
        require!(fragility_at_open <= 1_000, TrutinarError::InvalidVerdict);
        match mode {
            MODE_LIVE => require!((2..=8).contains(&seat_cap), TrutinarError::BadMode),
            // Practice rooms seat bots too, so they need room for them: gate
            // test 3 is one real seat and two simulated ones.
            MODE_PRACTICE => require!((2..=8).contains(&seat_cap), TrutinarError::BadMode),
            MODE_SOLO => require!(seat_cap == 1, TrutinarError::BadMode),
            _ => return err!(TrutinarError::BadMode),
        }

        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;
        room.host = ctx.accounts.host.key();
        room.mint = mint;
        room.room_id = room_id;
        room.mode = mode;
        room.seat_cap = seat_cap;
        room.state = STATE_OPEN;
        room.opened_at = now;
        room.window_start = 0;
        room.window_end = 0;
        room.seats = [Seat::default(); MAX_SEATS];
        room.fragility_at_open = fragility_at_open;
        room.evidence_hash = evidence_hash;
        room.draw_nonce = 0;
        room.draw_proof_hash = [0u8; EVIDENCE_HASH_LEN];
        room.bump = ctx.bumps.room;

        emit!(RoomCreated {
            room: room.key(),
            host: room.host,
            mint: room.mint,
            room_id,
            mode,
            seat_cap,
            opened_at: now,
        });
        Ok(())
    }

    /// Take a seat. One per wallet, only while the room is open, never after the
    /// window started. A full room starts its own clock.
    pub fn join_room(ctx: Context<JoinRoom>, simulated: u8) -> Result<()> {
        let room = &mut ctx.accounts.room;
        require!(room.state == STATE_OPEN, TrutinarError::RoomNotOpen);
        require!(room.window_start == 0, TrutinarError::RoomNotOpen);
        require!(room.seat_count() < room.seat_cap, TrutinarError::RoomFull);

        let player = ctx.accounts.player.key();
        require!(room.seat_of(&player).is_none(), TrutinarError::AlreadySeated);

        // Contract 5.5: a simulated seat exists only in a practice room.
        let simulated = if simulated != 0 { 1 } else { 0 };
        require!(simulated == 0 || room.mode == MODE_PRACTICE, TrutinarError::BadMode);

        // A practice room is a solo room: one real wallet, plus the simulated
        // seats that make it read as a crowd. Placed after the seat and mode
        // rules above, so a full room, a repeated wallet and a simulated seat in
        // a live room still report the error they reported before.
        if room.mode == MODE_PRACTICE && simulated == 0 {
            require!(
                room.seat_count() == count_simulated(room),
                TrutinarError::PracticeIsSolo
            );
        }

        let mut placed = false;
        for i in 0..MAX_SEATS {
            if room.seats[i].player == Pubkey::default() {
                room.seats[i] = Seat { player, verdict: VOTE_EMPTY, submitted_at: 0, simulated };
                placed = true;
                emit!(SeatJoined { room: room.key(), player, seat: i as u8, simulated });
                break;
            }
        }
        require!(placed, TrutinarError::RoomFull);

        if room.seat_count() >= room.seat_cap {
            let now = Clock::get()?.unix_timestamp;
            room.state = STATE_LIVE;
            room.window_start = now;
            room.window_end = now + WINDOW_SECONDS;
            emit!(RoomLive { room: room.key(), window_start: now, window_end: room.window_end });
        }
        Ok(())
    }

    /// Start the clock. Host only; a full room starts itself.
    pub fn start_room(ctx: Context<StartRoom>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;
        require!(room.host == ctx.accounts.host.key(), TrutinarError::Unauthorized);
        require!(room.state == STATE_OPEN, TrutinarError::RoomNotOpen);
        require!(room.seat_count() > 0, TrutinarError::NotSeated);

        room.state = STATE_LIVE;
        room.window_start = now;
        room.window_end = now + WINDOW_SECONDS;
        emit!(RoomLive { room: room.key(), window_start: now, window_end: room.window_end });
        Ok(())
    }

    /// Rule on the case: the seated wallet signs, or its session key does.
    pub fn submit_verdict(ctx: Context<SubmitVerdict>, verdict: u8, signal_tag: u8) -> Result<()> {
        require!(verdict == VOTE_RUG || verdict == VOTE_REAL, TrutinarError::InvalidVerdict);
        require!(signal_tag <= 4, TrutinarError::InvalidVerdict);

        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;
        require!(room.state == STATE_LIVE, TrutinarError::RoomNotLive);
        require!(now <= room.window_end, TrutinarError::WindowClosed);

        let player = match &ctx.accounts.session {
            Some(session) => {
                require!(session.expires_at > now, TrutinarError::SessionExpired);
                require!(session.room == room.key(), TrutinarError::Unauthorized);
                session.authority
            }
            None => ctx.accounts.signer.key(),
        };

        let seat = room.seat_of(&player).ok_or(TrutinarError::NotSeated)?;
        require!(room.seats[seat].verdict == VOTE_EMPTY, TrutinarError::AlreadyVoted);

        room.seats[seat].verdict = verdict;
        room.seats[seat].submitted_at = now;

        emit!(VerdictSubmitted {
            room: room.key(),
            player,
            seat: seat as u8,
            verdict,
            signal_tag,
            submitted_at: now,
        });
        Ok(())
    }

    /// Close the window. The host, or a wallet holding a seat in this room, signs.
    pub fn close_room(ctx: Context<CloseRoom>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;

        // Who may close: the host or a seated player. Checked before the state and
        // the clock, so a wallet with no part in the room is refused the same way
        // whatever the room's state happens to be.
        let closer = ctx.accounts.closer.key();
        require!(
            room.host == closer || room.seat_of(&closer).is_some(),
            TrutinarError::Unauthorized
        );

        require!(room.state == STATE_LIVE, TrutinarError::RoomNotLive);
        require!(now > room.window_end + CLOSE_GRACE_SECONDS, TrutinarError::NotClosedYet);

        let (rug, real) = tally(room);
        room.state = STATE_CLOSING;

        emit!(RoomClosed { room: room.key(), rug_votes: rug, real_votes: real, closed_at: now });
        Ok(())
    }

    /// Reclaim a room that was handed to the rollup and then never filled. The host signs, the
    /// room is still open, and its hour is over: the account is closed and the rent goes back to
    /// the host. Without this, an open room that nobody joined would sit in the delegation program
    /// holding its rent for ever, because close_room only ever accepts a live room.
    pub fn reclaim_open_room(ctx: Context<ReclaimOpenRoom>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let room = &ctx.accounts.room;
        require_keys_eq!(room.host, ctx.accounts.host.key(), TrutinarError::Unauthorized);
        require!(room.state == STATE_OPEN, TrutinarError::RoomNotLive);
        let hour_end = (room.room_id + 1) as i64 * 3600;
        require!(now > hour_end + CLOSE_GRACE_SECONDS, TrutinarError::NotClosedYet);
        emit!(RoomReclaimed { room: room.key(), host: room.host, reclaimed_at: now });
        Ok(())
    }

    /// Write the record. The host or a seated player signs, and it is idempotent.
    pub fn record_result(
        ctx: Context<RecordResult>,
        fragility_at_open: u16,
        evidence_hash: [u8; EVIDENCE_HASH_LEN],
    ) -> Result<()> {
        require!(fragility_at_open <= 1_000, TrutinarError::InvalidVerdict);

        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;

        // The record is the room's own. Only the host or a wallet holding a seat
        // in this room writes it, so the fragility and the evidence hash stored
        // come from someone who was in the room. Checked before the idempotent
        // return, so a stranger cannot take that path either.
        let writer = ctx.accounts.payer.key();
        require!(
            room.host == writer || room.seat_of(&writer).is_some(),
            TrutinarError::Unauthorized
        );

        // Idempotent: a record already written wins, and the second caller gets
        // a success rather than a duplicate or a corrupted account.
        if ctx.accounts.verdict.mint != Pubkey::default() {
            room.state = STATE_RECORDED;
            emit!(ResultAlreadyRecorded { room: room.key() });
            return Ok(());
        }

        require!(room.state == STATE_CLOSING, TrutinarError::NotClosedYet);

        // A draw requested but never consumed must not be papered over.
        require!(
            room.draw_nonce == 0 || room.draw_proof_hash != [0u8; EVIDENCE_HASH_LEN],
            TrutinarError::DrawMissing
        );

        // Evidence bound at create_room cannot be replaced here: the arguments
        // must match what the room already holds. A room opened before this
        // rule holds zeros, and keeps its old behaviour.
        if room.evidence_hash != [0u8; EVIDENCE_HASH_LEN] {
            require!(
                room.evidence_hash == evidence_hash && room.fragility_at_open == fragility_at_open,
                TrutinarError::EvidenceMismatch
            );
        }

        let (rug, real) = tally(room);
        let player_count = rug + real;
        let simulated_seats = count_simulated(room);

        // Contract section 2: fewer than two rulings is a practice record.
        let mode = if room.mode == MODE_LIVE && player_count >= 2 { MODE_LIVE } else { MODE_PRACTICE };

        let dissent = if rug > real { real } else { rug };
        let split_bps = if player_count > 0 {
            ((dissent as u32 * 10_000) / player_count as u32) as u16
        } else {
            0
        };

        let mut seat_votes = [VOTE_EMPTY; MAX_SEATS];
        for i in 0..MAX_SEATS {
            seat_votes[i] = room.seats[i].verdict;
        }

        let verdict = &mut ctx.accounts.verdict;
        verdict.mint = room.mint;
        verdict.room_id = room.room_id;
        verdict.mode = mode;
        verdict.opened_at = room.opened_at;
        verdict.closed_at = now;
        verdict.player_count = player_count;
        verdict.rug_votes = rug;
        verdict.real_votes = real;
        verdict.dissent = dissent;
        verdict.split_bps = split_bps;
        verdict.seats = seat_votes;
        verdict.simulated_seats = simulated_seats;
        verdict.fragility_at_open = fragility_at_open;
        verdict.rule_set_version = RULE_SET_VERSION;
        verdict.evidence_hash = evidence_hash;
        verdict.draw_proof_hash = room.draw_proof_hash;
        verdict.disclaimer = disclaimer_bytes();
        verdict.bump = ctx.bumps.verdict;

        room.state = STATE_RECORDED;
        room.fragility_at_open = fragility_at_open;
        room.evidence_hash = evidence_hash;

        emit!(ResultRecorded {
            room: room.key(),
            verdict: verdict.key(),
            mint: verdict.mint,
            room_id: verdict.room_id,
            mode,
            player_count,
            rug_votes: rug,
            real_votes: real,
            dissent,
            split_bps,
            simulated_seats,
            fragility_at_open,
            evidence_hash,
            disclaimer: verdict.disclaimer,
        });
        Ok(())
    }

    /// Fix the case before the window opens: one draw per room, committed now so
    /// the case cannot be chosen after the votes are in.
    pub fn draw_case(ctx: Context<DrawCase>, nonce: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;
        // Who may write the draw: the host or a seated player, the same rule close_room and
        // record_result apply. Without it any wallet could fix the commitment for a room it has no
        // part in, which is the one thing a commitment is supposed to prevent.
        let drawer = ctx.accounts.payer.key();
        require!(room.host == drawer || room.seat_of(&drawer).is_some(), TrutinarError::Unauthorized);
        require!(room.state == STATE_OPEN, TrutinarError::RoomNotOpen);
        require!(room.draw_nonce == 0, TrutinarError::DrawAlreadyTaken);

        let mut preimage = Vec::with_capacity(40);
        preimage.extend_from_slice(room.key().as_ref());
        preimage.extend_from_slice(&nonce.to_le_bytes());
        let proof_hash = hash(&preimage).to_bytes();

        let draw = &mut ctx.accounts.draw;
        draw.room = room.key();
        draw.nonce = nonce;
        draw.proof_hash = proof_hash;
        draw.requested_at = now;
        draw.consumed = 1;
        draw.bump = ctx.bumps.draw;

        room.draw_nonce = nonce;
        room.draw_proof_hash = proof_hash;

        emit!(CaseDrawn { room: room.key(), nonce, proof_hash, requested_at: now });
        Ok(())
    }

    /// Hand the room to the Ephemeral Rollup. The ER SDK needs anchor 1.x, so
    /// this repeats what it does by hand: buffer the account, zero it, assign it
    /// to the delegation program, then CPI the delegate instruction.
    /// Step one: buffer the room and zero it. Owner stays this program, so the
    /// data change is ours to make. Arguments carry the seeds because the room's
    /// own bytes are about to be zeroed.
    pub fn prepare_delegate_room(ctx: Context<PrepareDelegateRoom>, mint: Pubkey, room_id: u64) -> Result<()> {
        let room_info = ctx.accounts.room.to_account_info();
        let (expected, _) = Pubkey::find_program_address(&[ROOM_SEED, mint.as_ref(), &room_id.to_le_bytes()], &crate::ID);
        require_keys_eq!(room_info.key(), expected, TrutinarError::Unauthorized);
        let (buffer_key, buffer_bump) = Pubkey::find_program_address(&[DELEGATION_BUFFER_SEED, room_info.key().as_ref()], &crate::ID);
        require_keys_eq!(ctx.accounts.buffer.key(), buffer_key, TrutinarError::Unauthorized);

        let data_len = room_info.data_len();
        require!(data_len == Room::SPACE, TrutinarError::BadMode);
        {
            let data = room_info.try_borrow_data()?;
            require!(&data[..8] == Room::DISCRIMINATOR, TrutinarError::Unauthorized);
            // Who may hand a room to the rollup, and when. Without this any wallet
            // could zero any room in one transaction, and a room that failed to
            // delegate would sit there with its rent stuck and no owner to ask.
            let payer = ctx.accounts.payer.key();
            require!(holds_room(&data, &payer), TrutinarError::Unauthorized);
            let state = data[OFF_STATE];
            // A room may also be handed to the rollup while it is still open, by its own host,
            // once the host holds a seat. That is the order the product plays: the hand-off
            // happens before anyone takes the second seat, so the sixty-second window opens on
            // the rollup inside that second join instead of on the base layer beforehand, where
            // a wallet approval could eat it. Nothing is loosened for anyone else: holds_room
            // above already limits this instruction to the host or a seated player, and the open
            // case is the host's alone. An empty room is still refused, because a room with no
            // seat has nothing to hand over.
            let open_by_host = state == STATE_OPEN
                && &key_at(&data, OFF_HOST) == &payer
                && room_seats_taken(&data) > 0;
            require!(
                state == STATE_LIVE || state == STATE_CLOSING || open_by_host,
                TrutinarError::RoomNotLive
            );
        }

        let lamports = Rent::get()?.minimum_balance(data_len);
        let room_key_bytes = room_info.key().to_bytes();
        let buffer_seeds: &[&[u8]] = &[DELEGATION_BUFFER_SEED, &room_key_bytes, &[buffer_bump]];
        anchor_lang::system_program::create_account(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                anchor_lang::system_program::CreateAccount {
                    from: ctx.accounts.payer.to_account_info(),
                    to: ctx.accounts.buffer.to_account_info(),
                },
                &[buffer_seeds],
            ),
            lamports,
            data_len as u64,
            &crate::ID,
        )?;
        {
            let room_data = room_info.try_borrow_data()?;
            let buffer_info = ctx.accounts.buffer.to_account_info();
            let mut buffer_data = buffer_info.try_borrow_mut_data()?;
            buffer_data.copy_from_slice(&room_data[..]);
        }
        {
            let mut room_data = room_info.try_borrow_mut_data()?;
            for b in room_data.iter_mut() {
                *b = 0;
            }
        }
        emit!(RoomPrepared { room: room_info.key() });
        Ok(())
    }

    /// Put a room back when a delegation did not land. If the room was buffered
    /// and then the owner move or the delegation failed, the room is left zeroed
    /// and its bytes are still in the buffer. The host named in those bytes, or a
    /// wallet holding a seat in them, can copy them back and close the buffer, so
    /// a failed delegation costs a transaction and not the room.
    pub fn restore_room_from_buffer(ctx: Context<RestoreRoom>, mint: Pubkey, room_id: u64) -> Result<()> {
        let room_info = ctx.accounts.room.to_account_info();
        let buffer = ctx.accounts.buffer.to_account_info();
        let (expected, _) = Pubkey::find_program_address(
            &[ROOM_SEED, mint.as_ref(), &room_id.to_le_bytes()],
            &crate::ID,
        );
        require_keys_eq!(room_info.key(), expected, TrutinarError::Unauthorized);
        let (buffer_key, buffer_bump) = Pubkey::find_program_address(
            &[DELEGATION_BUFFER_SEED, room_info.key().as_ref()],
            &crate::ID,
        );
        require_keys_eq!(buffer.key(), buffer_key, TrutinarError::Unauthorized);
        require_keys_eq!(*room_info.owner, crate::ID, TrutinarError::Unauthorized);
        require_keys_eq!(*buffer.owner, crate::ID, TrutinarError::Unauthorized);

        // The room must still be the zeroed shell a failed delegation leaves.
        {
            let room_data = room_info.try_borrow_data()?;
            require!(room_data.iter().all(|b| *b == 0), TrutinarError::RoomNotOpen);
        }
        {
            let data = buffer.try_borrow_data()?;
            require!(data.len() == Room::SPACE, TrutinarError::Unauthorized);
            require!(&data[..8] == Room::DISCRIMINATOR, TrutinarError::Unauthorized);
            require_keys_eq!(key_at(&data, OFF_MINT), mint, TrutinarError::Unauthorized);
            let room_id_bytes: [u8; 8] = data[OFF_ROOM_ID..OFF_ROOM_ID + 8].try_into().map_err(|_| TrutinarError::Unauthorized)?;
            require!(u64::from_le_bytes(room_id_bytes) == room_id, TrutinarError::Unauthorized);
            let payer = ctx.accounts.payer.key();
            require!(holds_room(&data, &payer), TrutinarError::Unauthorized);
        }

        {
            let buffer_data = buffer.try_borrow_data()?;
            let mut room_data = room_info.try_borrow_mut_data()?;
            room_data.copy_from_slice(&buffer_data);
        }
        // Close the buffer the way delegate_room does: shrink it to nothing, hand it back to the
        // system program, then move its rent. A buffer that is merely drained stays allocated with
        // its 518 bytes, and the next prepare_delegate_room on this room fails with "account
        // already in use", which would make a room delegatable once and never again.
        buffer.resize(0)?;
        buffer.assign(&anchor_lang::system_program::ID);
        let rent_left = buffer.lamports();
        if rent_left > 0 {
            let payer_info = ctx.accounts.payer.to_account_info();
            let ix = anchor_lang::solana_program::system_instruction::transfer(&buffer.key(), payer_info.key, rent_left);
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[buffer.clone(), payer_info.clone(), ctx.accounts.system_program.to_account_info()],
                &[&[DELEGATION_BUFFER_SEED, &room_info.key().to_bytes(), &[buffer_bump]]],
            )?;
        }
        emit!(RoomRestored { room: room_info.key() });
        Ok(())
    }

    /// Step two: move the owner. The runtime only allows an owner change on an
    /// account whose data is already zeroed, which step one did.
    pub fn assign_delegate_room(ctx: Context<AssignDelegateRoom>, mint: Pubkey, room_id: u64) -> Result<()> {
        let room_info = ctx.accounts.room.to_account_info();
        let (expected, room_bump) = Pubkey::find_program_address(&[ROOM_SEED, mint.as_ref(), &room_id.to_le_bytes()], &crate::ID);
        require_keys_eq!(room_info.key(), expected, TrutinarError::Unauthorized);
        require_keys_eq!(ctx.accounts.delegation_program.key(), DELEGATION_PROGRAM_ID, TrutinarError::Unauthorized);

        let room_id_bytes = room_id.to_le_bytes();
        let mint_bytes = mint.to_bytes();
        let room_seeds: &[&[u8]] = &[ROOM_SEED, &mint_bytes, &room_id_bytes, &[room_bump]];

        // Hand it to the system program first: only the owner can assign, and
        // the system program is the only one that can then pass it on.
        room_info.assign(&anchor_lang::system_program::ID);
        anchor_lang::system_program::assign(CpiContext::new_with_signer(
            ctx.accounts.system_program.to_account_info(),
            anchor_lang::system_program::Assign { account_to_assign: room_info.clone() },
            &[room_seeds],
        ), &DELEGATION_PROGRAM_ID)?;
        emit!(RoomOwnerMoved { room: room_info.key() });
        Ok(())
    }

    /// Step three: the delegation CPI itself. No data and no owner change here.
    pub fn delegate_room(ctx: Context<DelegateRoom>, mint: Pubkey, room_id: u64, commit_frequency_ms: u32, validator: Pubkey) -> Result<()> {
        // The caller does not get to choose the cluster: a delegation to a validator
        // we did not intend would put the room somewhere this product does not serve.
        require_keys_eq!(validator, ER_VALIDATOR, TrutinarError::Unauthorized);
        let room_info = ctx.accounts.room.to_account_info();
        let room_key = room_info.key();
        let (expected, room_bump) = Pubkey::find_program_address(&[ROOM_SEED, mint.as_ref(), &room_id.to_le_bytes()], &crate::ID);
        require_keys_eq!(room_key, expected, TrutinarError::Unauthorized);

        require_keys_eq!(ctx.accounts.delegation_program.key(), DELEGATION_PROGRAM_ID, TrutinarError::Unauthorized);
        let (buffer_key, _) = Pubkey::find_program_address(&[DELEGATION_BUFFER_SEED, room_key.as_ref()], &crate::ID);
        require_keys_eq!(ctx.accounts.buffer.key(), buffer_key, TrutinarError::Unauthorized);
        let (record_key, _) = Pubkey::find_program_address(&[b"delegation", room_key.as_ref()], &DELEGATION_PROGRAM_ID);
        require_keys_eq!(ctx.accounts.delegation_record.key(), record_key, TrutinarError::Unauthorized);
        let (meta_key, _) = Pubkey::find_program_address(&[b"delegation-metadata", room_key.as_ref()], &DELEGATION_PROGRAM_ID);
        require_keys_eq!(ctx.accounts.delegation_metadata.key(), meta_key, TrutinarError::Unauthorized);

        let room_id_bytes = room_id.to_le_bytes();
        let mint_bytes = mint.to_bytes();
        let room_seeds: &[&[u8]] = &[ROOM_SEED, &mint_bytes, &room_id_bytes, &[room_bump]];

        let seeds_vec: Vec<Vec<u8>> = vec![ROOM_SEED.to_vec(), mint_bytes.to_vec(), room_id_bytes.to_vec()];
        let mut data = Vec::with_capacity(64);
        data.extend_from_slice(&0u64.to_le_bytes()); // DlpDiscriminator::Delegate
        data.extend_from_slice(&commit_frequency_ms.to_le_bytes());
        data.extend_from_slice(&(seeds_vec.len() as u32).to_le_bytes());
        for seed in &seeds_vec {
            data.extend_from_slice(&(seed.len() as u32).to_le_bytes());
            data.extend_from_slice(seed);
        }
        data.push(1); // validator: Some, the rollup this room is delegated to
        data.extend_from_slice(&validator.to_bytes());

        let ix = Instruction {
            program_id: DELEGATION_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.payer.key(), true),
                AccountMeta::new(room_key, true),
                AccountMeta::new_readonly(crate::ID, false),
                AccountMeta::new(buffer_key, false),
                AccountMeta::new(record_key, false),
                AccountMeta::new(meta_key, false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
            ],
            data,
        };
        anchor_lang::solana_program::program::invoke_signed(
            &ix,
            &[
                ctx.accounts.payer.to_account_info(),
                room_info.clone(),
                ctx.accounts.owner_program.to_account_info(),
                ctx.accounts.buffer.to_account_info(),
                ctx.accounts.delegation_record.to_account_info(),
                ctx.accounts.delegation_metadata.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            &[room_seeds],
        )?;

        // Close the buffer the way the ER SDK does: shrink it, hand it back to
        // the system program, then move its rent to the payer.
        let buffer_info = ctx.accounts.buffer.to_account_info();
        let payer_info = ctx.accounts.payer.to_account_info();
        let (_, buffer_bump) = Pubkey::find_program_address(&[DELEGATION_BUFFER_SEED, room_key.as_ref()], &crate::ID);
        let buffer_seeds: &[&[u8]] = &[DELEGATION_BUFFER_SEED, &room_key.to_bytes(), &[buffer_bump]];
        buffer_info.resize(0)?;
        buffer_info.assign(&anchor_lang::system_program::ID);
        let rent_left = buffer_info.lamports();
        if rent_left > 0 {
            let close_ix = anchor_lang::solana_program::system_instruction::transfer(&buffer_key, payer_info.key, rent_left);
            anchor_lang::solana_program::program::invoke_signed(
                &close_ix,
                &[buffer_info.clone(), payer_info.clone(), ctx.accounts.system_program.to_account_info()],
                &[buffer_seeds],
            )?;
        }

        emit!(RoomDelegated { room: room_key, commit_frequency_ms, validator });
        Ok(())
    }

    /// Ask the delegation program itself to undelegate the room. The room signs
    /// for itself, which is why this cannot be sent straight from a client.
    pub fn request_undelegate_room(ctx: Context<RequestUndelegateRoom>, mint: Pubkey, room_id: u64) -> Result<()> {
        let room_info = ctx.accounts.room.to_account_info();
        let room_key = room_info.key();
        let (expected, room_bump) = Pubkey::find_program_address(&[ROOM_SEED, mint.as_ref(), &room_id.to_le_bytes()], &crate::ID);
        require_keys_eq!(room_key, expected, TrutinarError::Unauthorized);
        require_keys_eq!(ctx.accounts.delegation_program.key(), DELEGATION_PROGRAM_ID, TrutinarError::Unauthorized);
        let (request_key, _) = Pubkey::find_program_address(&[b"undelegation-request", room_key.as_ref()], &DELEGATION_PROGRAM_ID);
        require_keys_eq!(ctx.accounts.undelegation_request.key(), request_key, TrutinarError::Unauthorized);
        let (record_key, _) = Pubkey::find_program_address(&[b"delegation", room_key.as_ref()], &DELEGATION_PROGRAM_ID);
        require_keys_eq!(ctx.accounts.delegation_record.key(), record_key, TrutinarError::Unauthorized);
        let (meta_key, _) = Pubkey::find_program_address(&[b"delegation-metadata", room_key.as_ref()], &DELEGATION_PROGRAM_ID);
        require_keys_eq!(ctx.accounts.delegation_metadata.key(), meta_key, TrutinarError::Unauthorized);

        let room_id_bytes = room_id.to_le_bytes();
        let mint_bytes = mint.to_bytes();
        let room_seeds: &[&[u8]] = &[ROOM_SEED, &mint_bytes, &room_id_bytes, &[room_bump]];

        let ix = Instruction {
            program_id: DELEGATION_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.payer.key(), true),
                AccountMeta::new_readonly(room_key, true),
                AccountMeta::new_readonly(crate::ID, false),
                AccountMeta::new(request_key, false),
                AccountMeta::new_readonly(record_key, false),
                AccountMeta::new(meta_key, false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
            ],
            data: 26u64.to_le_bytes().to_vec(), // DlpDiscriminator::RequestUndelegation
        };
        anchor_lang::solana_program::program::invoke_signed(
            &ix,
            &[
                ctx.accounts.payer.to_account_info(),
                room_info.clone(),
                ctx.accounts.owner_program.to_account_info(),
                ctx.accounts.undelegation_request.to_account_info(),
                ctx.accounts.delegation_record.to_account_info(),
                ctx.accounts.delegation_metadata.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            &[room_seeds],
        )?;
        emit!(RoomUndelegationRequested { room: room_key });
        Ok(())
    }

    /// The undelegation callback. The delegation program calls this on the base
    /// layer after the rollup commits the room's final state. It re-creates the
    /// room PDA under this program and copies the committed bytes back into it,
    /// which is what returns the room to this program's ownership with the votes
    /// and the close the rollup wrote.
    pub fn process_undelegation(
        ctx: Context<ProcessUndelegation>,
        account_seeds: Vec<Vec<u8>>,
    ) -> Result<()> {
        let room_info = ctx.accounts.base_account.to_account_info();
        let buffer = ctx.accounts.buffer.to_account_info();
        let payer = ctx.accounts.payer.to_account_info();
        let system_program = ctx.accounts.system_program.to_account_info();

        // The delegation program signs for the buffer; nothing else may.
        require!(buffer.is_signer, TrutinarError::Unauthorized);
        require_keys_eq!(*buffer.owner, DELEGATION_PROGRAM_ID, TrutinarError::Unauthorized);
        let (expected_buffer, _) = Pubkey::find_program_address(
            &[UNDELEGATE_BUFFER_SEED, room_info.key().as_ref()],
            &DELEGATION_PROGRAM_ID,
        );
        require_keys_eq!(buffer.key(), expected_buffer, TrutinarError::Unauthorized);

        let seeds: Vec<&[u8]> = account_seeds.iter().map(|v| v.as_slice()).collect();
        let (expected_room, room_bump) = Pubkey::find_program_address(&seeds, &crate::ID);
        require_keys_eq!(room_info.key(), expected_room, TrutinarError::Unauthorized);

        // What is about to be copied must be this room, in a shape this program
        // can own: the same seeds, the right length, the right discriminator, and
        // fields inside the ranges the program itself writes. The buffer is signed
        // by the delegation program, but that only proves where it came from, not
        // that its bytes are a Room.
        require!(seeds.len() == 3, TrutinarError::Unauthorized);
        require!(seeds[0] == ROOM_SEED, TrutinarError::Unauthorized);
        let mint_from_seeds = Pubkey::new_from_array(seeds[1].try_into().map_err(|_| TrutinarError::Unauthorized)?);
        let room_id_from_seeds = u64::from_le_bytes(seeds[2].try_into().map_err(|_| TrutinarError::Unauthorized)?);
        require!(buffer.data_len() == Room::SPACE, TrutinarError::Unauthorized);
        {
            let data = buffer.try_borrow_data()?;
            require!(&data[..8] == Room::DISCRIMINATOR, TrutinarError::Unauthorized);
            require_keys_eq!(key_at(&data, OFF_MINT), mint_from_seeds, TrutinarError::Unauthorized);
            let room_id_bytes: [u8; 8] = data[OFF_ROOM_ID..OFF_ROOM_ID + 8].try_into().map_err(|_| TrutinarError::Unauthorized)?;
            require!(u64::from_le_bytes(room_id_bytes) == room_id_from_seeds, TrutinarError::Unauthorized);
            require!(data[OFF_MODE] <= MODE_SOLO, TrutinarError::BadMode);
            require!((1..=MAX_SEATS as u8).contains(&data[OFF_SEAT_CAP]), TrutinarError::BadMode);
            require!(data[OFF_STATE] <= STATE_RECORDED, TrutinarError::Unauthorized);
            for i in 0..MAX_SEATS {
                let vote = data[OFF_SEATS + i * Seat::LEN + 32];
                require!(vote <= VOTE_REAL, TrutinarError::InvalidVerdict);
            }
            // The fields the first version of this check took on trust. A fragility the program
            // itself would refuse at open (over 1000) makes the room permanently unrecordable,
            // because record_result rejects that number as an argument, so it is refused here
            // rather than copied in. The timestamps have one shape the program writes: an open
            // room has no window, and a started one has opened_at <= start <= end.
            let fragility = u16::from_le_bytes(
                data[OFF_FRAGILITY..OFF_FRAGILITY + 2].try_into().map_err(|_| TrutinarError::Unauthorized)?,
            );
            require!(fragility <= 1_000, TrutinarError::InvalidVerdict);
            let opened_at = i64::from_le_bytes(data[OFF_OPENED_AT..OFF_OPENED_AT + 8].try_into().map_err(|_| TrutinarError::Unauthorized)?);
            let window_start = i64::from_le_bytes(data[OFF_WINDOW_START..OFF_WINDOW_START + 8].try_into().map_err(|_| TrutinarError::Unauthorized)?);
            let window_end = i64::from_le_bytes(data[OFF_WINDOW_END..OFF_WINDOW_END + 8].try_into().map_err(|_| TrutinarError::Unauthorized)?);
            if data[OFF_STATE] == STATE_OPEN {
                require!(window_start == 0 && window_end == 0, TrutinarError::Unauthorized);
            } else {
                require!(opened_at <= window_start && window_start <= window_end, TrutinarError::Unauthorized);
            }
            require!(data[OFF_BUMP] == room_bump, TrutinarError::Unauthorized);
        }

        let space = buffer.data_len();
        let rent = Rent::get()?.minimum_balance(space);
        let mut signer_seeds: Vec<&[u8]> = seeds.clone();
        let bump_slice = [room_bump];
        signer_seeds.push(&bump_slice);
        let signers: &[&[&[u8]]] = &[&signer_seeds];

        if room_info.lamports() == 0 {
            anchor_lang::system_program::create_account(
                CpiContext::new_with_signer(
                    system_program.clone(),
                    anchor_lang::system_program::CreateAccount {
                        from: payer.clone(),
                        to: room_info.clone(),
                    },
                    signers,
                ),
                rent,
                space as u64,
                &crate::ID,
            )?;
        } else {
            let shortfall = rent.saturating_sub(room_info.lamports());
            if shortfall > 0 {
                anchor_lang::system_program::transfer(
                    CpiContext::new(
                        system_program.clone(),
                        anchor_lang::system_program::Transfer {
                            from: payer.clone(),
                            to: room_info.clone(),
                        },
                    ),
                    shortfall,
                )?;
            }
            anchor_lang::system_program::allocate(
                CpiContext::new_with_signer(
                    system_program.clone(),
                    anchor_lang::system_program::Allocate {
                        account_to_allocate: room_info.clone(),
                    },
                    signers,
                ),
                space as u64,
            )?;
            anchor_lang::system_program::assign(
                CpiContext::new_with_signer(
                    system_program.clone(),
                    anchor_lang::system_program::Assign {
                        account_to_assign: room_info.clone(),
                    },
                    signers,
                ),
                &crate::ID,
            )?;
        }

        {
            let buffer_data = buffer.try_borrow_data()?;
            let mut room_data = room_info.try_borrow_mut_data()?;
            room_data.copy_from_slice(&buffer_data);
        }

        emit!(RoomReturned { room: room_info.key() });
        Ok(())
    }

    /// Ask the ER to commit the room back to the base layer. Sent to the ER.
    pub fn commit_room(ctx: Context<MagicRoom>) -> Result<()> {
        require_holds_room(&ctx.accounts.room.to_account_info(), &ctx.accounts.payer.key())?;
        schedule(MAGIC_SCHEDULE_COMMIT, ctx.accounts.payer.to_account_info(), ctx.accounts.room.to_account_info(), ctx.accounts.magic_context.to_account_info(), ctx.accounts.magic_program.to_account_info())
    }

    /// Ask the ER to commit and then hand the room back to this program, using
    /// the intent bundle the current ER SDK builds (`ScheduleIntentBundle`).
    /// The old `ScheduleCommitAndUndelegate` variant lands but is not processed.
    pub fn undelegate_room(ctx: Context<MagicRoom>) -> Result<()> {
        // Same rule as every other instruction that acts on a room: the host or a seated player.
        // Without it anyone could hand a room back in the middle of its sixty-second window and
        // end a round that two players were in the middle of.
        require_holds_room(&ctx.accounts.room.to_account_info(), &ctx.accounts.payer.key())?;
        schedule_intent_bundle(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.room.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
            2,
        )
    }
}

/// CPI to the magic program with a commit-and-undelegate intent bundle. Bincode
/// layout: enum tag, Option commit (None), Option commit_and_undelegate (Some),
/// CommitTypeArgs::Standalone with one account index, UndelegateTypeArgs::
/// Standalone, two None options, empty action list.
fn schedule_intent_bundle<'info>(
    payer: AccountInfo<'info>,
    account: AccountInfo<'info>,
    magic_context: AccountInfo<'info>,
    magic_program: AccountInfo<'info>,
    account_index: u8,
) -> Result<()> {
    require_keys_eq!(*magic_program.key, MAGIC_PROGRAM_ID, TrutinarError::Unauthorized);
    require_keys_eq!(*magic_context.key, MAGIC_CONTEXT_ID, TrutinarError::Unauthorized);
    let mut data = Vec::with_capacity(32);
    data.extend_from_slice(&MAGIC_SCHEDULE_INTENT_BUNDLE.to_le_bytes());
    data.push(0); // commit: None
    data.push(1); // commit_and_undelegate: Some
    data.extend_from_slice(&0u32.to_le_bytes()); // CommitTypeArgs::Standalone
    data.extend_from_slice(&1u64.to_le_bytes()); // one account index
    data.push(account_index);
    data.extend_from_slice(&0u32.to_le_bytes()); // UndelegateTypeArgs::Standalone
    data.push(0); // commit_finalize: None
    data.push(0); // commit_finalize_and_undelegate: None
    data.extend_from_slice(&0u64.to_le_bytes()); // no standalone actions
    let ix = Instruction {
        program_id: MAGIC_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*payer.key, true),
            AccountMeta::new(*magic_context.key, false),
            AccountMeta::new(*account.key, false),
        ],
        data,
    };
    invoke(&ix, &[payer, magic_context, account])?;
    Ok(())
}

/// CPI to the magic program: schedule a commit, or a commit plus undelegation.
fn schedule<'info>(
    variant: u32,
    payer: AccountInfo<'info>,
    account: AccountInfo<'info>,
    magic_context: AccountInfo<'info>,
    magic_program: AccountInfo<'info>,
) -> Result<()> {
    require_keys_eq!(*magic_program.key, MAGIC_PROGRAM_ID, TrutinarError::Unauthorized);
    require_keys_eq!(*magic_context.key, MAGIC_CONTEXT_ID, TrutinarError::Unauthorized);
    let ix = Instruction {
        program_id: MAGIC_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*payer.key, true),
            AccountMeta::new(*magic_context.key, false),
            AccountMeta::new(*account.key, false),
        ],
        data: variant.to_le_bytes().to_vec(),
    };
    invoke(&ix, &[payer, magic_context, account])?;
    Ok(())
}


/// The room's fields at the offsets the site and the proof page already read, so a
/// check here and a read there cannot disagree. Body layout, after the 8 byte
/// discriminator: host 0..32, mint 32..64, room_id 64..72, mode 72, seat_cap 73,
/// state 74, seats from 99, each 32 player + 1 vote + 8 time + 1 simulated.
const OFF_HOST: usize = 8;
const OFF_MINT: usize = 8 + 32;
const OFF_ROOM_ID: usize = 8 + 64;
const OFF_MODE: usize = 8 + 72;
const OFF_SEAT_CAP: usize = 8 + 73;
const OFF_STATE: usize = 8 + 74;
const OFF_SEATS: usize = 8 + 99;
const OFF_OPENED_AT: usize = 8 + 75;
const OFF_WINDOW_START: usize = 8 + 83;
const OFF_WINDOW_END: usize = 8 + 91;
const OFF_FRAGILITY: usize = 8 + 435;
const OFF_BUMP: usize = 8 + 509;

fn key_at(data: &[u8], at: usize) -> Pubkey {
    let mut out = [0u8; 32];
    out.copy_from_slice(&data[at..at + 32]);
    Pubkey::new_from_array(out)
}

/// Is this wallet the room's host, or holding a seat in it?
/// How many seats in the raw room bytes hold a player. Read from the bytes rather than from a
/// deserialized Room because prepare_delegate_room works on the account data directly.
fn room_seats_taken(data: &[u8]) -> u32 {
    let mut n = 0;
    for i in 0..MAX_SEATS {
        let at = OFF_SEATS + i * Seat::LEN;
        if key_at(data, at) != Pubkey::default() {
            n += 1;
        }
    }
    n
}

/// The same rule as holds_room, for an account this program does not own: on the rollup the room
/// belongs to the delegation program, so it arrives unchecked and its bytes are the only evidence of
/// who may act on it.
fn require_holds_room(room_info: &anchor_lang::prelude::AccountInfo, who: &Pubkey) -> Result<()> {
    let data = room_info.try_borrow_data()?;
    require!(data.len() == Room::SPACE, TrutinarError::Unauthorized);
    require!(&data[..8] == Room::DISCRIMINATOR, TrutinarError::Unauthorized);
    require!(holds_room(&data, who), TrutinarError::Unauthorized);
    Ok(())
}

fn holds_room(data: &[u8], who: &Pubkey) -> bool {
    if &key_at(data, OFF_HOST) == who {
        return true;
    }
    for i in 0..MAX_SEATS {
        let at = OFF_SEATS + i * Seat::LEN;
        if &key_at(data, at) == who {
            return true;
        }
    }
    false
}

fn tally(room: &Room) -> (u8, u8) {
    let mut rug = 0u8;
    let mut real = 0u8;
    for i in 0..MAX_SEATS {
        match room.seats[i].verdict {
            VOTE_RUG => rug = rug.saturating_add(1),
            VOTE_REAL => real = real.saturating_add(1),
            _ => {}
        }
    }
    (rug, real)
}

fn count_simulated(room: &Room) -> u8 {
    let mut n = 0u8;
    for i in 0..MAX_SEATS {
        if room.seats[i].player != Pubkey::default() && room.seats[i].simulated != 0 {
            n = n.saturating_add(1);
        }
    }
    n
}

#[derive(Accounts)]
pub struct InitPlayer<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = Player::SPACE, seeds = [PLAYER_SEED, authority.key().as_ref()], bump)]
    pub player: Account<'info, Player>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AuthoriseSession<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub room: Account<'info, Room>,
    /// CHECK: the throwaway public key that will sign taps. It never signs here.
    pub session_signer: UncheckedAccount<'info>,
    #[account(
        init,
        payer = authority,
        space = SessionKey::SPACE,
        seeds = [SESSION_SEED, session_signer.key().as_ref()],
        bump,
    )]
    pub session: Account<'info, SessionKey>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(room_id: u64, mint: Pubkey, seat_cap: u8, mode: u8, fragility_at_open: u16, evidence_hash: [u8; EVIDENCE_HASH_LEN])]
pub struct CreateRoom<'info> {
    #[account(mut)]
    pub host: Signer<'info>,
    #[account(
        init,
        payer = host,
        space = Room::SPACE,
        seeds = [ROOM_SEED, mint.as_ref(), &room_id.to_le_bytes()],
        bump,
    )]
    pub room: Account<'info, Room>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct JoinRoom<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut)]
    pub room: Account<'info, Room>,
}

#[derive(Accounts)]
pub struct StartRoom<'info> {
    #[account(mut)]
    pub room: Account<'info, Room>,
    pub host: Signer<'info>,
}

#[derive(Accounts)]
pub struct SubmitVerdict<'info> {
    #[account(mut)]
    pub room: Account<'info, Room>,
    /// The wallet, or its session key.
    pub signer: Signer<'info>,
    /// Present when a session key signs. Seeds are keyed on the signer.
    #[account(seeds = [SESSION_SEED, signer.key().as_ref()], bump = session.bump)]
    pub session: Option<Account<'info, SessionKey>>,
}

/// The host reclaims a room that was never filled, and the rent goes back to it.
#[derive(Accounts)]
pub struct ReclaimOpenRoom<'info> {
    /// Closed to the host: the rent it holds goes back to the wallet that paid it.
    #[account(mut, close = host)]
    pub room: Account<'info, Room>,
    #[account(mut)]
    pub host: Signer<'info>,
}

/// The host or a seated wallet closes the window, and signs to do it.
#[derive(Accounts)]
pub struct CloseRoom<'info> {
    #[account(mut)]
    pub room: Account<'info, Room>,
    /// Checked in the body against the room's host and its seats.
    pub closer: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(fragility_at_open: u16, evidence_hash: [u8; EVIDENCE_HASH_LEN])]
pub struct RecordResult<'info> {
    #[account(mut)]
    pub room: Account<'info, Room>,
    #[account(
        init_if_needed,
        payer = payer,
        space = Verdict::SPACE,
        seeds = [VERDICT_SEED, room.mint.as_ref(), &room.room_id.to_le_bytes()],
        bump,
    )]
    pub verdict: Account<'info, Verdict>,
    /// The host or a seated wallet. Checked in the body, not only by the runtime.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct DrawCase<'info> {
    #[account(mut)]
    pub room: Account<'info, Room>,
    #[account(
        init,
        payer = payer,
        space = Draw::SPACE,
        seeds = [DRAW_SEED, room.key().as_ref()],
        bump,
    )]
    pub draw: Account<'info, Draw>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PrepareDelegateRoom<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the room PDA, checked against mint and room_id in the body
    #[account(mut, owner = crate::ID)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: the delegate buffer PDA, checked in the body
    #[account(mut)]
    pub buffer: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AssignDelegateRoom<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the room PDA, checked against mint and room_id in the body
    #[account(mut, owner = crate::ID)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: the delegation program
    pub delegation_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct DelegateRoom<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the room PDA, checked against mint and room_id in the body
    #[account(mut)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: the delegate buffer PDA, checked against its seeds in the body
    #[account(mut)]
    pub buffer: UncheckedAccount<'info>,
    /// CHECK: delegation record PDA owned by the delegation program
    #[account(mut)]
    pub delegation_record: UncheckedAccount<'info>,
    /// CHECK: delegation metadata PDA owned by the delegation program
    #[account(mut)]
    pub delegation_metadata: UncheckedAccount<'info>,
    /// CHECK: the delegation program itself
    pub delegation_program: UncheckedAccount<'info>,
    /// CHECK: this program's own account, which the delegation CPI must see
    #[account(address = crate::ID)]
    pub owner_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RequestUndelegateRoom<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the delegated room, checked against mint and room_id in the body
    #[account(mut)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: this program's own account
    #[account(address = crate::ID)]
    pub owner_program: UncheckedAccount<'info>,
    /// CHECK: the undelegation request PDA
    #[account(mut)]
    pub undelegation_request: UncheckedAccount<'info>,
    /// CHECK: delegation record PDA
    #[account(mut)]
    pub delegation_record: UncheckedAccount<'info>,
    /// CHECK: delegation metadata PDA
    #[account(mut)]
    pub delegation_metadata: UncheckedAccount<'info>,
    /// CHECK: the delegation program
    pub delegation_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RestoreRoom<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the room PDA, checked against mint and room_id in the body
    #[account(mut)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: the delegate buffer PDA, checked against its seeds in the body
    #[account(mut)]
    pub buffer: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ProcessUndelegation<'info> {
    /// CHECK: the room PDA being returned; untyped because its owner changes here
    #[account(mut)]
    pub base_account: UncheckedAccount<'info>,
    /// CHECK: the canonical undelegation buffer, owned by the delegation program
    #[account(mut)]
    pub buffer: UncheckedAccount<'info>,
    /// CHECK: pays the rent when the room is re-created
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct MagicRoom<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: a delegated room, owned by the delegation program while it lives in the ER
    #[account(mut)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: the magic context account
    #[account(mut)]
    pub magic_context: UncheckedAccount<'info>,
    /// CHECK: the magic program
    pub magic_program: UncheckedAccount<'info>,
}

#[event]
pub struct RoomPrepared { pub room: Pubkey }

#[event]
pub struct RoomOwnerMoved { pub room: Pubkey }

#[event]
pub struct RoomUndelegationRequested { pub room: Pubkey }

#[event]
pub struct RoomReturned { pub room: Pubkey }

#[event]
pub struct RoomRestored { pub room: Pubkey }

#[event]
pub struct RoomDelegated { pub room: Pubkey, pub commit_frequency_ms: u32, pub validator: Pubkey }

#[event]
pub struct PlayerInitialised { pub player: Pubkey, pub authority: Pubkey, pub created_at: i64 }

#[event]
pub struct SessionAuthorised { pub authority: Pubkey, pub signer: Pubkey, pub room: Pubkey, pub expires_at: i64 }

#[event]
pub struct RoomCreated { pub room: Pubkey, pub host: Pubkey, pub mint: Pubkey, pub room_id: u64, pub mode: u8, pub seat_cap: u8, pub opened_at: i64 }

#[event]
pub struct SeatJoined { pub room: Pubkey, pub player: Pubkey, pub seat: u8, pub simulated: u8 }

#[event]
pub struct RoomLive { pub room: Pubkey, pub window_start: i64, pub window_end: i64 }
#[event]
pub struct RoomReclaimed { pub room: Pubkey, pub host: Pubkey, pub reclaimed_at: i64 }

#[event]
pub struct VerdictSubmitted { pub room: Pubkey, pub player: Pubkey, pub seat: u8, pub verdict: u8, pub signal_tag: u8, pub submitted_at: i64 }

#[event]
pub struct RoomClosed { pub room: Pubkey, pub rug_votes: u8, pub real_votes: u8, pub closed_at: i64 }

#[event]
pub struct ResultRecorded {
    pub room: Pubkey,
    pub verdict: Pubkey,
    pub mint: Pubkey,
    pub room_id: u64,
    pub mode: u8,
    pub player_count: u8,
    pub rug_votes: u8,
    pub real_votes: u8,
    pub dissent: u8,
    pub split_bps: u16,
    pub simulated_seats: u8,
    pub fragility_at_open: u16,
    pub evidence_hash: [u8; EVIDENCE_HASH_LEN],
    pub disclaimer: [u8; DISCLAIMER_LEN],
}

#[event]
pub struct ResultAlreadyRecorded { pub room: Pubkey }

#[event]
pub struct CaseDrawn { pub room: Pubkey, pub nonce: u64, pub proof_hash: [u8; EVIDENCE_HASH_LEN], pub requested_at: i64 }

#[error_code]
pub enum TrutinarError {
    #[msg("RoomFull: no free seat in this room")]
    RoomFull,
    #[msg("NotSeated: this wallet has no seat")]
    NotSeated,
    #[msg("AlreadyVoted: this seat already ruled")]
    AlreadyVoted,
    #[msg("WindowClosed: the ruling window is closed")]
    WindowClosed,
    #[msg("NotClosedYet: the window has not passed")]
    NotClosedYet,
    #[msg("InvalidVerdict: verdict must be 1 or 2, tag 0..4")]
    InvalidVerdict,
    #[msg("BadMode: seat cap and mode disagree")]
    BadMode,
    #[msg("DrawMissing: a draw was requested but never consumed")]
    DrawMissing,
    #[msg("Unauthorized: host-only call by a non-host")]
    Unauthorized,
    #[msg("RoomNotOpen: the room is not open for this")]
    RoomNotOpen,
    #[msg("RoomNotLive: the room is not live")]
    RoomNotLive,
    #[msg("SessionExpired: the session key has expired")]
    SessionExpired,
    #[msg("AlreadySeated: this wallet already has a seat")]
    AlreadySeated,
    #[msg("DrawAlreadyTaken: this room already has a case")]
    DrawAlreadyTaken,
    #[msg("PracticeIsSolo: a practice room has one real seat")]
    PracticeIsSolo,
    #[msg("EvidenceMissing: create_room needs a non-zero evidence hash")]
    EvidenceMissing,
    #[msg("EvidenceMismatch: record differs from the evidence bound at create_room")]
    EvidenceMismatch,
}
