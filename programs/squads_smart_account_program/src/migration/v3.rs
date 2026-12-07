//! Migration from v3 (Squads MPL). v3 has no permissions, time lock or config authority, so every
//! successor signer gets every permission and the successor has no settings authority and no time
//! lock. v3 authority `N` (1 to 256) moves to smart account `N - 1`.

use anchor_lang::prelude::*;
use solana_program::pubkey;

use super::MirroredSettings;
use crate::errors::SmartAccountError;
use crate::state::{Permissions, SmartAccountSigner};

pub const LEGACY_V3_PROGRAM_ID: Pubkey = pubkey!("SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu");

/// `sha256("account:Ms")[..8]`: the Anchor discriminator of the v3 `Ms` account.
pub const MS_DISCRIMINATOR: [u8; 8] = [70, 118, 9, 108, 254, 215, 31, 120];

pub const SEED_SQUAD: &[u8] = b"squad";
pub const SEED_MULTISIG: &[u8] = b"multisig";
pub const SEED_AUTHORITY: &[u8] = b"authority";

/// The highest v3 authority index with a successor smart account: `N - 1` must fit a `u8`.
pub const MAX_AUTHORITY_INDEX: u32 = 256;

/// The v3 `Ms` layout: discriminator (8), threshold (u16), authority index (u16), transaction
/// index (u32), change index (u32), bump (u8), create key (32), allow external execute (bool),
/// then the keys (u32 length, 32 bytes each).
const THRESHOLD_OFFSET: usize = 8;
const KEYS_LENGTH_OFFSET: usize = 54;
const KEYS_OFFSET: usize = 58;

/// The v3 multisig PDA of `create_key`.
pub fn get_v3_multisig_pda(create_key: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[SEED_SQUAD, create_key.as_ref(), SEED_MULTISIG],
        &LEGACY_V3_PROGRAM_ID,
    )
}

/// The v3 authority `authority_index` of `multisig`. v3 signs for it in `execute_transaction` and
/// `execute_instruction`, after the v3 approvals.
pub fn get_v3_authority_pda(multisig: &Pubkey, authority_index: u32) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            SEED_SQUAD,
            multisig.as_ref(),
            &authority_index.to_le_bytes(),
            SEED_AUTHORITY,
        ],
        &LEGACY_V3_PROGRAM_ID,
    )
}

/// The successor smart account index of v3 authority `authority_index`: `authority_index - 1`.
/// Fails outside 1 to 256: authority 0 is the v3 multisig itself.
pub fn v3_account_index(authority_index: u32) -> Result<u8> {
    authority_index
        .checked_sub(1)
        .and_then(|index| u8::try_from(index).ok())
        .ok_or_else(|| error!(SmartAccountError::MigrationInvalidAuthorityIndex))
}

/// The seed byte of the successor smart account of `authority_index` in `MigrationAccountsV3`.
/// Valid only after the range check (1 to 256); there it equals `v3_account_index`.
pub fn v3_account_seed(authority_index: u32) -> [u8; 1] {
    [authority_index.wrapping_sub(1) as u8]
}

/// The governance of a v3 multisig.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct V3Multisig {
    pub threshold: u16,
    pub keys: Vec<Pubkey>,
}

/// The member count of v3 `Ms` account data, read without decoding the keys. `None` without the
/// `Ms` discriminator.
pub fn v3_member_count(data: &[u8]) -> Option<usize> {
    if !data.starts_with(&MS_DISCRIMINATOR) {
        return None;
    }
    let length = data.get(KEYS_LENGTH_OFFSET..KEYS_OFFSET)?;
    usize::try_from(u32::from_le_bytes(length.try_into().ok()?)).ok()
}

/// Decodes the governance of a v3 `Ms` account owned by `owner`. `None` for another owner, another
/// discriminator, or data that is too short. Bytes after the keys (realloc headroom) are ignored.
pub fn decode_v3_multisig(owner: &Pubkey, data: &[u8]) -> Option<V3Multisig> {
    if *owner != LEGACY_V3_PROGRAM_ID {
        return None;
    }
    let count = v3_member_count(data)?;
    let threshold = data.get(THRESHOLD_OFFSET..THRESHOLD_OFFSET + 2)?;
    let end = count.checked_mul(32)?.checked_add(KEYS_OFFSET)?;
    let keys = data
        .get(KEYS_OFFSET..end)?
        .chunks_exact(32)
        .map(|key| Pubkey::try_from(key).ok())
        .collect::<Option<Vec<_>>>()?;
    Some(V3Multisig {
        threshold: u16::from_le_bytes(threshold.try_into().ok()?),
        keys,
    })
}

/// The successor governance of a v3 multisig: its keys with every permission, sorted by key (v3
/// keeps them sorted), its threshold, no time lock and no settings authority.
pub fn mirror_v3(source: &V3Multisig) -> MirroredSettings {
    let mut signers: Vec<SmartAccountSigner> = source
        .keys
        .iter()
        .map(|key| SmartAccountSigner {
            key: *key,
            permissions: Permissions::all(),
        })
        .collect();
    signers.sort_by_key(|signer| signer.key);
    MirroredSettings {
        settings_authority: Pubkey::default(),
        threshold: source.threshold,
        time_lock: 0,
        signers,
    }
}
