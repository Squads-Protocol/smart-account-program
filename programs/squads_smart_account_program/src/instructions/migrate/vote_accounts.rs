use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::program::invoke;

use super::common::*;
use crate::errors::SmartAccountError;
use crate::events::{MigrationAssetKind, MigrationOutcome, MigrationScope, MigrationSkipReason};
use crate::migration::accounts::vote_withdrawer;
use crate::migration::{CLOCK_SYSVAR_ID, VOTE_PROGRAM_ID};

#[derive(Accounts)]
pub struct MigrateV4VoteAccounts<'info> {
    pub migration: MigrationAccountsV4<'info>,

    #[account(address = CLOCK_SYSVAR_ID @ SmartAccountError::InvalidAccount)]
    /// CHECK: the address.
    pub clock: UncheckedAccount<'info>,

    #[account(address = VOTE_PROGRAM_ID @ SmartAccountError::InvalidAccount)]
    /// CHECK: the address.
    pub vote_program: UncheckedAccount<'info>,
    // `remaining_accounts`: one writable vote account for each item.
}

impl<'info> MigrateV4VoteAccounts<'info> {
    /// Moves the withdrawer of vote accounts to the successor smart account. The authorized voter
    /// stays: its changes have per-epoch rules, and the withdrawer can change it later.
    pub fn migrate_v4_vote_accounts(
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
        let outcomes = migrate_vote_accounts(
            &migration,
            &accounts.clock.to_account_info(),
            &accounts.vote_program.to_account_info(),
        )?;
        migration.emit(MigrationScope::VoteAccounts, outcomes, args.memo)
    }
}

/// Moves the withdrawer of each item account (a vote account).
pub(crate) fn migrate_vote_accounts<'info>(
    migration: &MigrationCall<'_, 'info>,
    clock: &AccountInfo<'info>,
    vote_program: &AccountInfo<'info>,
) -> Result<Vec<MigrationOutcome>> {
    migration
        .items
        .iter()
        .map(|vote| migrate_withdrawer(migration, clock, vote_program, vote))
        .collect()
}

fn migrate_withdrawer<'info>(
    migration: &MigrationCall<'_, 'info>,
    clock: &AccountInfo<'info>,
    vote_program: &AccountInfo<'info>,
    vote: &AccountInfo<'info>,
) -> Result<MigrationOutcome> {
    let outcome = |result| MigrationOutcome {
        kind: MigrationAssetKind::VoteWithdrawer,
        account: vote.key(),
        result,
    };
    let withdrawer = if *vote.owner == VOTE_PROGRAM_ID {
        vote_withdrawer(&vote.try_borrow_data()?)
    } else {
        None
    };
    let source_vault = migration.source_vault.clone();
    match withdrawer {
        None => return Ok(outcome(skipped(MigrationSkipReason::Missing))),
        Some(withdrawer) if withdrawer != source_vault.key() => {
            return Ok(outcome(skipped(MigrationSkipReason::NotAuthority)))
        }
        Some(_) => {}
    }
    // Vote `Authorize` (bincode: variant 1, new authority, `VoteAuthorize::Withdrawer` = 1). The
    // unchecked variant: the successor cannot sign during the source execution.
    let data = [
        1u32.to_le_bytes().as_slice(),
        migration.smart_account.key.as_ref(),
        1u32.to_le_bytes().as_slice(),
    ]
    .concat();
    invoke(
        &Instruction {
            program_id: VOTE_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(vote.key(), false),
                AccountMeta::new_readonly(clock.key(), false),
                AccountMeta::new_readonly(source_vault.key(), true),
            ],
            data,
        },
        &[vote.clone(), clock.clone(), source_vault, vote_program.clone()],
    )?;
    Ok(outcome(moved(0, false)))
}
