use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::program::invoke;

use super::common::*;
use crate::errors::SmartAccountError;
use crate::events::{MigrationAssetKind, MigrationOutcome, MigrationScope, MigrationSkipReason};
use crate::migration::accounts::program_data_authority;
use crate::migration::BPF_LOADER_UPGRADEABLE_ID;

#[derive(Accounts)]
pub struct MigrateV4Programs<'info> {
    pub migration: MigrationAccountsV4<'info>,

    #[account(address = BPF_LOADER_UPGRADEABLE_ID @ SmartAccountError::InvalidAccount)]
    /// CHECK: the address.
    pub bpf_loader_upgradeable: UncheckedAccount<'info>,
    // `remaining_accounts`: one writable program data account for each item.
}

impl<'info> MigrateV4Programs<'info> {
    /// Moves the upgrade authority of loader-v3 programs from the v4 vault to the successor smart
    /// account. Loader-v4 programs are not supported: their `TransferAuthority` needs the new
    /// authority to sign, and the successor cannot sign while v4 executes this call.
    pub fn migrate_v4_programs(
        ctx: Context<'_, '_, 'info, 'info, Self>,
        args: MigrateV4AuthoritiesArgs,
    ) -> Result<()> {
        let accounts = &ctx.accounts;
        let migration = accounts.migration.begin(
            ctx.remaining_accounts,
            1,
            args.vault_index,
            args.config_authority_vault_index,
        )?;
        let outcomes =
            migrate_programs(&migration, &accounts.bpf_loader_upgradeable.to_account_info())?;
        migration.emit(MigrationScope::Programs, outcomes, args.memo)
    }
}

/// Moves the upgrade authority of each item account (a loader-v3 `ProgramData`).
pub(crate) fn migrate_programs<'info>(
    migration: &MigrationCall<'_, 'info>,
    loader: &AccountInfo<'info>,
) -> Result<Vec<MigrationOutcome>> {
    migration
        .items
        .iter()
        .map(|program_data| migrate_upgrade_authority(migration, loader, program_data))
        .collect()
}

fn migrate_upgrade_authority<'info>(
    migration: &MigrationCall<'_, 'info>,
    loader: &AccountInfo<'info>,
    program_data: &AccountInfo<'info>,
) -> Result<MigrationOutcome> {
    let outcome = |result| MigrationOutcome {
        kind: MigrationAssetKind::UpgradeAuthority,
        account: program_data.key(),
        result,
    };
    let authority = if *program_data.owner == BPF_LOADER_UPGRADEABLE_ID {
        program_data_authority(&program_data.try_borrow_data()?)
    } else {
        None
    };
    let source_vault = migration.source_vault.clone();
    match authority {
        None => return Ok(outcome(skipped(MigrationSkipReason::Missing))),
        Some(authority) if authority != Some(source_vault.key()) => {
            return Ok(outcome(skipped(MigrationSkipReason::NotAuthority)))
        }
        Some(_) => {}
    }
    // `SetAuthority` (bincode variant 4), not the checked variant: the successor cannot sign
    // during the source execution, and the program derives it.
    let smart_account = migration.smart_account.clone();
    invoke(
        &Instruction {
            program_id: BPF_LOADER_UPGRADEABLE_ID,
            accounts: vec![
                AccountMeta::new(program_data.key(), false),
                AccountMeta::new_readonly(source_vault.key(), true),
                AccountMeta::new_readonly(smart_account.key(), false),
            ],
            data: vec![4, 0, 0, 0],
        },
        &[program_data.clone(), source_vault, smart_account, loader.clone()],
    )?;
    Ok(outcome(moved(0, false)))
}
