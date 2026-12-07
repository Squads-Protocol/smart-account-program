//! Migration from Squads v4 and v3 multisigs. The successor of a source multisig is the `Settings`
//! PDA with seed `successor_settings_seed(source program, source multisig)`. Only a source vault,
//! after source consensus, can create it. Each `migrate_*` call moves one asset class from a source
//! vault to the mapped successor smart account. See MIGRATION_SAFETY.md.

use anchor_lang::prelude::*;
use solana_program::hash::hashv;
use solana_program::pubkey;

use crate::errors::SmartAccountError;
use crate::state::{SmartAccountSigner, SEED_PREFIX, SEED_SETTINGS, SEED_SMART_ACCOUNT};

pub mod accounts;
pub mod token;
pub mod v3;

pub const LEGACY_V4_PROGRAM_ID: Pubkey = pubkey!("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");
pub const TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_PROGRAM_ID: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const ASSOCIATED_TOKEN_PROGRAM_ID: Pubkey =
    pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
pub const BPF_LOADER_UPGRADEABLE_ID: Pubkey =
    pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
pub const STAKE_PROGRAM_ID: Pubkey = pubkey!("Stake11111111111111111111111111111111111111");
pub const VOTE_PROGRAM_ID: Pubkey = pubkey!("Vote111111111111111111111111111111111111111");
pub const CLOCK_SYSVAR_ID: Pubkey = pubkey!("SysvarC1ock11111111111111111111111111111111");

/// The domain tag of the successor seed hash.
pub const SUCCESSOR_SEED_TAG: &[u8] = b"smart_account_migration_successor";

/// Every successor seed has this bit set. `create_smart_account` seeds come from a counter that
/// starts at 1 and never reaches it.
pub const SUCCESSOR_SEED_FLAG: u128 = 1 << 127;

/// The most items in one migrate call. The event stays under the CPI data limit (10 KiB) with
/// three outcomes per item (stakes) and a memo of 1 KiB.
pub const MAX_MIGRATE_ITEMS: usize = 64;

/// v4 seeds: multisig `[b"multisig", b"multisig", create_key]`, vault
/// `[b"multisig", multisig, b"vault", [index]]`.
pub const V4_SEED_PREFIX: &[u8] = b"multisig";
pub const V4_SEED_MULTISIG: &[u8] = b"multisig";
pub const V4_SEED_VAULT: &[u8] = b"vault";

/// `sha256("account:Multisig")[..8]`: the Anchor discriminator of the v4 `Multisig` account.
pub const V4_MULTISIG_DISCRIMINATOR: [u8; 8] = [0xe0, 0x74, 0x79, 0xba, 0x44, 0xa1, 0x4f, 0xec];

/// The `Settings` seed of the successor of `source_multisig`, a multisig of `source_program`.
pub fn successor_settings_seed(source_program: &Pubkey, source_multisig: &Pubkey) -> u128 {
    let hash = hashv(&[
        SUCCESSOR_SEED_TAG,
        source_program.as_ref(),
        source_multisig.as_ref(),
    ])
    .to_bytes();
    let mut low = [0u8; 16];
    low.copy_from_slice(&hash[..16]);
    u128::from_le_bytes(low) | SUCCESSOR_SEED_FLAG
}

/// The successor `Settings` PDA of `source_multisig` and its bump.
pub fn get_successor_settings_pda(
    source_program: &Pubkey,
    source_multisig: &Pubkey,
) -> (Pubkey, u8) {
    let seed = successor_settings_seed(source_program, source_multisig);
    Pubkey::find_program_address(&[SEED_PREFIX, SEED_SETTINGS, &seed.to_le_bytes()], &crate::ID)
}

/// The smart account (vault) `account_index` of `settings`.
pub fn get_smart_account_pda(settings: &Pubkey, account_index: u8) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[SEED_PREFIX, settings.as_ref(), SEED_SMART_ACCOUNT, &[account_index]],
        &crate::ID,
    )
}

/// The v4 vault `vault_index` of `multisig`.
pub fn get_v4_vault_pda(multisig: &Pubkey, vault_index: u8) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[V4_SEED_PREFIX, multisig.as_ref(), V4_SEED_VAULT, &[vault_index]],
        &LEGACY_V4_PROGRAM_ID,
    )
}

/// The v4 multisig PDA of `create_key`.
pub fn get_v4_multisig_pda(create_key: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[V4_SEED_PREFIX, V4_SEED_MULTISIG, create_key.as_ref()],
        &LEGACY_V4_PROGRAM_ID,
    )
}

pub fn get_associated_token_address(
    owner: &Pubkey,
    mint: &Pubkey,
    token_program: &Pubkey,
) -> Pubkey {
    Pubkey::find_program_address(
        &[owner.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ASSOCIATED_TOKEN_PROGRAM_ID,
    )
    .0
}

/// The v4 `Multisig` account. v4 keeps `members` sorted by key, with the same permission mask as
/// smart account signers (Initiate, Vote, Execute).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct V4Multisig {
    pub create_key: Pubkey,
    pub config_authority: Pubkey,
    pub threshold: u16,
    pub time_lock: u32,
    pub transaction_index: u64,
    pub stale_transaction_index: u64,
    pub rent_collector: Option<Pubkey>,
    pub bump: u8,
    pub members: Vec<SmartAccountSigner>,
}

/// Decodes v4 `Multisig` account data owned by `owner`. `None` for another owner, another
/// discriminator or bad data. Bytes after the members (realloc headroom) are ignored.
pub fn decode_v4_multisig(owner: &Pubkey, data: &[u8]) -> Option<V4Multisig> {
    if *owner != LEGACY_V4_PROGRAM_ID {
        return None;
    }
    let mut rest = data.strip_prefix(&V4_MULTISIG_DISCRIMINATOR)?;
    V4Multisig::deserialize(&mut rest).ok()
}

/// The governance that a successor gets from its source multisig.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MirroredSettings {
    pub settings_authority: Pubkey,
    pub threshold: u16,
    pub time_lock: u32,
    pub signers: Vec<SmartAccountSigner>,
}

/// Maps `value` from the v4 vault `hint` of `source` to the smart account with the same index of
/// `successor`. Without a hint, `value` stays. A hint that does not name `value` fails.
pub fn map_vault(
    value: &Pubkey,
    hint: Option<u8>,
    source: &Pubkey,
    successor: &Pubkey,
) -> Result<Pubkey> {
    let Some(index) = hint else {
        return Ok(*value);
    };
    require_keys_eq!(
        get_v4_vault_pda(source, index).0,
        *value,
        SmartAccountError::MigrationInvalidVaultHint
    );
    Ok(get_smart_account_pda(successor, index).0)
}

/// The successor governance of a v4 multisig: its members, threshold and time lock, with its config
/// authority (mapped with the hint) as the settings authority. The v4 rent collector has no smart
/// account field: the rent of closed accounts always goes back to their payer.
pub fn mirror_v4(
    source: &V4Multisig,
    source_key: &Pubkey,
    successor_key: &Pubkey,
    config_authority_hint: Option<u8>,
) -> Result<MirroredSettings> {
    Ok(MirroredSettings {
        settings_authority: map_vault(
            &source.config_authority,
            config_authority_hint,
            source_key,
            successor_key,
        )?,
        threshold: source.threshold,
        time_lock: source.time_lock,
        signers: source.members.clone(),
    })
}

/// Fails unless the successor governance is `mirror`: the same signers with the same permissions,
/// threshold, time lock and settings authority. Both programs keep signers sorted by key.
pub fn check_mirrored(
    mirror: &MirroredSettings,
    signers: &[SmartAccountSigner],
    threshold: u16,
    time_lock: u32,
    settings_authority: &Pubkey,
) -> Result<()> {
    let same = signers == mirror.signers.as_slice()
        && threshold == mirror.threshold
        && time_lock == mirror.time_lock
        && *settings_authority == mirror.settings_authority;
    require!(same, SmartAccountError::MigrationGovernanceMismatch);
    Ok(())
}

/// The item count of a migrate call: `accounts` item accounts, `per_item` each (0: no items).
/// Fails for a partial item, then for more than `MAX_MIGRATE_ITEMS` items.
pub fn migrate_item_count(accounts: usize, per_item: usize) -> Result<usize> {
    let items = match per_item {
        0 => (accounts == 0).then_some(0),
        n => (accounts % n == 0).then_some(accounts / n),
    }
    .ok_or(SmartAccountError::MigrationInvalidAssetAccounts)?;
    require!(
        items <= MAX_MIGRATE_ITEMS,
        SmartAccountError::InvalidInstructionArgs
    );
    Ok(items)
}

#[cfg(test)]
mod tests;
