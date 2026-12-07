//! Readers of the native accounts that a migration moves authority over: stake accounts, vote
//! accounts and loader-v3 `ProgramData` accounts. Each reads only the fields it needs.

use anchor_lang::prelude::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StakeMeta {
    pub staker: Pubkey,
    pub withdrawer: Pubkey,
    pub lockup_unix_timestamp: i64,
    pub lockup_epoch: u64,
    pub custodian: Pubkey,
}

fn key_at(data: &[u8], start: usize) -> Option<Pubkey> {
    Pubkey::try_from(data.get(start..start + 32)?).ok()
}

fn bytes8_at(data: &[u8], start: usize) -> Option<[u8; 8]> {
    data.get(start..start + 8)?.try_into().ok()
}

/// The `Meta` of an `Initialized` (1) or `Stake` (2) stake account. Bincode layout: tag (u32),
/// rent reserve (u64), staker, withdrawer, lockup timestamp (i64), lockup epoch (u64), custodian.
pub fn stake_meta(data: &[u8]) -> Option<StakeMeta> {
    let tag = u32::from_le_bytes(data.get(..4)?.try_into().ok()?);
    if !matches!(tag, 1 | 2) {
        return None;
    }
    Some(StakeMeta {
        staker: key_at(data, 12)?,
        withdrawer: key_at(data, 44)?,
        lockup_unix_timestamp: i64::from_le_bytes(bytes8_at(data, 76)?),
        lockup_epoch: u64::from_le_bytes(bytes8_at(data, 84)?),
        custodian: key_at(data, 92)?,
    })
}

/// The authorized withdrawer of a vote account. `VoteStateVersions` tags 1 (`V1_14_11`), 2 (`V3`)
/// and 3 (`V4`) store it after the tag (u32) and `node_pubkey`. Tag 0 (`V0_23_5`, also the layout
/// of an uninitialized account) stores it elsewhere; the reader returns `None` for it.
pub fn vote_withdrawer(data: &[u8]) -> Option<Pubkey> {
    let tag = u32::from_le_bytes(data.get(..4)?.try_into().ok()?);
    match tag {
        1..=3 => key_at(data, 36),
        _ => None,
    }
}

/// The upgrade authority of a loader-v3 `ProgramData` account: bincode tag `3` (u32), slot (u64),
/// then `Option<Pubkey>`. `None` if the data is not `ProgramData`.
pub fn program_data_authority(data: &[u8]) -> Option<Option<Pubkey>> {
    if data.get(..4)? != 3u32.to_le_bytes() {
        return None;
    }
    match data.get(12)? {
        0 => Some(None),
        1 => Some(Some(key_at(data, 13)?)),
        _ => None,
    }
}
