use anchor_lang::prelude::*;

use crate::errors::SmartAccountError;
use crate::events::{
    LogAuthorityInfo, MigrationEvent, MigrationOutcome, MigrationResult, MigrationScope,
    MigrationSkipReason, MigrationSourceVault, SmartAccountEvent,
};
use crate::migration::v3::{
    decode_v3_multisig, mirror_v3, v3_account_index, v3_account_seed, LEGACY_V3_PROGRAM_ID,
    MAX_AUTHORITY_INDEX, SEED_AUTHORITY, SEED_SQUAD,
};
use crate::migration::{
    check_mirrored, decode_v4_multisig, migrate_item_count, mirror_v4, successor_settings_seed,
    MirroredSettings, V4Multisig, LEGACY_V4_PROGRAM_ID, V4_SEED_PREFIX, V4_SEED_VAULT,
};
use crate::program::SquadsSmartAccountProgram;
use crate::state::{
    get_settings_signer_seeds, Settings, SEED_PREFIX, SEED_SETTINGS, SEED_SMART_ACCOUNT,
};

/// Arguments of the v4 stake, vote account and program migrations. The items are the remaining
/// accounts, one account each.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct MigrateV4AuthoritiesArgs {
    /// The v4 vault index. Every v4 migrate instruction starts its arguments with this field.
    pub vault_index: u8,
    /// Set if the v4 `config_authority` is the v4 vault with this index.
    pub config_authority_vault_index: Option<u8>,
    /// Memo is used for indexing only.
    pub memo: Option<String>,
}

/// Arguments of the v3 stake, vote account and program migrations. The items are the remaining
/// accounts, one account each.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct MigrateV3AuthoritiesArgs {
    /// The v3 authority index (1 to 256). Every v3 migrate instruction starts with this field.
    pub authority_index: u32,
    /// Memo is used for indexing only.
    pub memo: Option<String>,
}

/// Decodes the v4 `Multisig` in `info` after the owner and discriminator checks.
pub(crate) fn load_v4_multisig(info: &AccountInfo) -> Result<V4Multisig> {
    decode_v4_multisig(info.owner, &info.try_borrow_data()?)
        .ok_or_else(|| error!(SmartAccountError::InvalidAccount))
}

/// Fails unless `settings` has the governance `mirror`.
pub(crate) fn check_settings(mirror: &MirroredSettings, settings: &Settings) -> Result<()> {
    check_mirrored(
        mirror,
        &settings.signers,
        settings.threshold,
        settings.time_lock,
        &settings.settings_authority,
    )
}

/// The accounts of every v4 migrate instruction. Each instruction's arguments start with
/// `vault_index`, which the seeds read.
#[derive(Accounts)]
#[instruction(vault_index: u8)]
pub struct MigrationAccountsV4<'info> {
    #[account(owner = LEGACY_V4_PROGRAM_ID @ SmartAccountError::IllegalAccountOwner)]
    /// The v4 multisig.
    /// CHECK: the owner here; the discriminator and layout when it is decoded.
    pub source_multisig: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [
            V4_SEED_PREFIX,
            source_multisig.key().as_ref(),
            V4_SEED_VAULT,
            &[vault_index],
        ],
        bump,
        seeds::program = LEGACY_V4_PROGRAM_ID,
    )]
    /// The v4 vault. Only v4 signs for it, in a vault transaction that the v4 members approved.
    pub source_vault: Signer<'info>,

    #[account(
        seeds = [
            SEED_PREFIX,
            SEED_SETTINGS,
            &successor_settings_seed(&LEGACY_V4_PROGRAM_ID, &source_multisig.key()).to_le_bytes(),
        ],
        bump = settings.bump,
    )]
    /// The successor of `source_multisig`.
    pub settings: Box<Account<'info, Settings>>,

    #[account(
        mut,
        seeds = [SEED_PREFIX, settings.key().as_ref(), SEED_SMART_ACCOUNT, &[vault_index]],
        bump
    )]
    /// The successor smart account with the same index: the destination of every asset.
    /// CHECK: the seeds.
    pub smart_account: UncheckedAccount<'info>,

    pub program: Program<'info, SquadsSmartAccountProgram>,
}

/// The accounts of every v3 migrate instruction. Each instruction's arguments start with
/// `authority_index` (1 to 256), which the seeds read. The destination is `authority_index - 1`.
#[derive(Accounts)]
#[instruction(authority_index: u32)]
pub struct MigrationAccountsV3<'info> {
    // The range check runs here, before the seeds below use `authority_index - 1`.
    #[account(
        owner = LEGACY_V3_PROGRAM_ID @ SmartAccountError::IllegalAccountOwner,
        constraint = (1..=MAX_AUTHORITY_INDEX).contains(&authority_index)
            @ SmartAccountError::MigrationInvalidAuthorityIndex,
    )]
    /// The v3 multisig.
    /// CHECK: the owner here; the discriminator and layout when it is decoded.
    pub source_multisig: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [
            SEED_SQUAD,
            source_multisig.key().as_ref(),
            &authority_index.to_le_bytes(),
            SEED_AUTHORITY,
        ],
        bump,
        seeds::program = LEGACY_V3_PROGRAM_ID,
    )]
    /// The v3 authority. Only v3 signs for it, in a v3 transaction that the v3 members approved.
    pub source_vault: Signer<'info>,

    #[account(
        seeds = [
            SEED_PREFIX,
            SEED_SETTINGS,
            &successor_settings_seed(&LEGACY_V3_PROGRAM_ID, &source_multisig.key()).to_le_bytes(),
        ],
        bump = settings.bump,
    )]
    /// The successor of `source_multisig`.
    pub settings: Box<Account<'info, Settings>>,

    #[account(
        mut,
        seeds = [
            SEED_PREFIX,
            settings.key().as_ref(),
            SEED_SMART_ACCOUNT,
            &v3_account_seed(authority_index),
        ],
        bump
    )]
    /// The successor smart account `authority_index - 1`: the destination of every asset.
    /// CHECK: the seeds.
    pub smart_account: UncheckedAccount<'info>,

    pub program: Program<'info, SquadsSmartAccountProgram>,
}

/// One migrate call after its lineage and governance checks. Both lineages build it, and the
/// asset movers read only it.
pub struct MigrationCall<'a, 'info> {
    pub source_multisig: Pubkey,
    pub source_vault: AccountInfo<'info>,
    pub settings: &'a Account<'info, Settings>,
    pub smart_account: AccountInfo<'info>,
    pub program: AccountInfo<'info>,
    pub source: MigrationSourceVault,
    /// The index of the successor `smart_account`.
    pub account_index: u8,
    pub items: &'a [AccountInfo<'info>],
}

impl MigrationCall<'_, '_> {
    /// Logs the `MigrationEvent` of this call, with the successor settings as the log authority.
    pub fn emit(
        &self,
        scope: MigrationScope,
        outcomes: Vec<MigrationOutcome>,
        memo: Option<String>,
    ) -> Result<()> {
        let event = MigrationEvent {
            scope,
            settings_pubkey: self.settings.key(),
            source_multisig: self.source_multisig,
            source: self.source,
            account_index: self.account_index,
            source_vault: self.source_vault.key(),
            smart_account: self.smart_account.key(),
            outcomes,
            memo,
        };
        let log_authority = LogAuthorityInfo {
            authority: self.settings.to_account_info(),
            authority_seeds: get_settings_signer_seeds(self.settings.seed),
            bump: self.settings.bump,
            program: self.program.clone(),
        };
        SmartAccountEvent::MigrationEvent(event).log(&log_authority)
    }
}

impl<'info> MigrationAccountsV4<'info> {
    /// Checks the governance and the item accounts (`per_item` each; 0: no items).
    pub fn begin<'a>(
        &'a self,
        remaining: &'a [AccountInfo<'info>],
        per_item: usize,
        vault_index: u8,
        config_authority_vault_index: Option<u8>,
    ) -> Result<MigrationCall<'a, 'info>> {
        let source = load_v4_multisig(&self.source_multisig)?;
        let mirror = mirror_v4(
            &source,
            &self.source_multisig.key(),
            &self.settings.key(),
            config_authority_vault_index,
        )?;
        check_settings(&mirror, &self.settings)?;
        migrate_item_count(remaining.len(), per_item)?;
        Ok(MigrationCall {
            source_multisig: self.source_multisig.key(),
            source_vault: self.source_vault.to_account_info(),
            settings: &self.settings,
            smart_account: self.smart_account.to_account_info(),
            program: self.program.to_account_info(),
            source: MigrationSourceVault::V4 { vault_index },
            account_index: vault_index,
            items: remaining,
        })
    }
}

impl<'info> MigrationAccountsV3<'info> {
    /// Checks the governance and the item accounts (`per_item` each; 0: no items).
    pub fn begin<'a>(
        &'a self,
        remaining: &'a [AccountInfo<'info>],
        per_item: usize,
        authority_index: u32,
    ) -> Result<MigrationCall<'a, 'info>> {
        let source = decode_v3_multisig(
            self.source_multisig.owner,
            &self.source_multisig.try_borrow_data()?,
        )
        .ok_or_else(|| error!(SmartAccountError::InvalidAccount))?;
        check_settings(&mirror_v3(&source), &self.settings)?;
        migrate_item_count(remaining.len(), per_item)?;
        Ok(MigrationCall {
            source_multisig: self.source_multisig.key(),
            source_vault: self.source_vault.to_account_info(),
            settings: &self.settings,
            smart_account: self.smart_account.to_account_info(),
            program: self.program.to_account_info(),
            source: MigrationSourceVault::V3 { authority_index },
            account_index: v3_account_index(authority_index)?,
            items: remaining,
        })
    }
}

pub(crate) fn moved(amount: u64, closed: bool) -> MigrationResult {
    MigrationResult::Moved { amount, closed }
}

pub(crate) fn skipped(reason: MigrationSkipReason) -> MigrationResult {
    MigrationResult::Skipped(reason)
}
