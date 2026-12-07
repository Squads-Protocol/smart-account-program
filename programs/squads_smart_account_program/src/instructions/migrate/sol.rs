use anchor_lang::prelude::*;
use anchor_lang::system_program;

use super::common::*;
use crate::errors::SmartAccountError;
use crate::events::{MigrationAssetKind, MigrationOutcome, MigrationScope, MigrationSkipReason};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct MigrateV4SolArgs {
    /// The v4 vault index. Every v4 migrate instruction starts its arguments with this field.
    pub vault_index: u8,
    /// Set if the v4 `config_authority` is the v4 vault with this index.
    pub config_authority_vault_index: Option<u8>,
    /// Lamports to leave in the v4 vault: 0, or at least the rent-exempt minimum.
    pub keep: u64,
    /// Memo is used for indexing only.
    pub memo: Option<String>,
}

#[derive(Accounts)]
pub struct MigrateV4Sol<'info> {
    pub migration: MigrationAccountsV4<'info>,
    pub system_program: Program<'info, System>,
}

impl<'info> MigrateV4Sol<'info> {
    /// Moves the SOL of a v4 vault, minus `keep`, to the successor smart account.
    pub fn migrate_v4_sol(
        ctx: Context<'_, '_, 'info, 'info, Self>,
        args: MigrateV4SolArgs,
    ) -> Result<()> {
        let migration = ctx.accounts.migration.begin(
            ctx.remaining_accounts,
            0,
            args.vault_index,
            args.config_authority_vault_index,
        )?;
        let outcome = migrate_sol(&migration, &ctx.accounts.system_program, args.keep)?;
        migration.emit(MigrationScope::Sol, vec![outcome], args.memo)
    }
}

/// Moves the SOL of the source vault, minus `keep`, to the successor smart account.
pub(crate) fn migrate_sol<'info>(
    migration: &MigrationCall<'_, 'info>,
    system: &Program<'info, System>,
    keep: u64,
) -> Result<MigrationOutcome> {
    let rent = Rent::get()?.minimum_balance(0);
    require!(
        keep == 0 || keep >= rent,
        SmartAccountError::MigrationInvalidAmount
    );
    let lamports = migration.source_vault.lamports().saturating_sub(keep);
    // An empty destination needs at least the rent minimum.
    let empty = lamports == 0 || (migration.smart_account.lamports() == 0 && lamports < rent);
    let result = if empty {
        skipped(MigrationSkipReason::Empty)
    } else {
        system_program::transfer(
            CpiContext::new(
                system.to_account_info(),
                system_program::Transfer {
                    from: migration.source_vault.clone(),
                    to: migration.smart_account.clone(),
                },
            ),
            lamports,
        )?;
        moved(lamports, false)
    };
    Ok(MigrationOutcome {
        kind: MigrationAssetKind::Sol,
        account: migration.source_vault.key(),
        result,
    })
}
