use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::program::invoke;

use super::common::*;
use crate::errors::SmartAccountError;
use crate::events::{
    MigrationAssetKind, MigrationOutcome, MigrationResult, MigrationScope, MigrationSkipReason,
};
use crate::migration::accounts::stake_meta;
use crate::migration::{CLOCK_SYSVAR_ID, STAKE_PROGRAM_ID};

#[derive(Accounts)]
pub struct MigrateV4Stakes<'info> {
    pub migration: MigrationAccountsV4<'info>,

    #[account(address = CLOCK_SYSVAR_ID @ SmartAccountError::InvalidAccount)]
    /// CHECK: the address.
    pub clock: UncheckedAccount<'info>,

    #[account(address = STAKE_PROGRAM_ID @ SmartAccountError::InvalidAccount)]
    /// CHECK: the address.
    pub stake_program: UncheckedAccount<'info>,
    // `remaining_accounts`: one writable stake account for each item.
}

impl<'info> MigrateV4Stakes<'info> {
    /// Moves the staker, withdrawer and lockup custodian roles that the v4 vault holds to the
    /// successor smart account. The stake stays delegated. A withdrawer under a lockup is skipped.
    pub fn migrate_v4_stakes(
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
        let outcomes = migrate_stakes(
            &migration,
            &accounts.clock.to_account_info(),
            &accounts.stake_program.to_account_info(),
        )?;
        migration.emit(MigrationScope::Stakes, outcomes, args.memo)
    }
}

/// Moves the stake roles of each item account (a stake account): three outcomes each (staker,
/// withdrawer, custodian).
pub(crate) fn migrate_stakes<'info>(
    migration: &MigrationCall<'_, 'info>,
    clock: &AccountInfo<'info>,
    stake_program: &AccountInfo<'info>,
) -> Result<Vec<MigrationOutcome>> {
    let mover = StakeMover {
        migration,
        clock,
        stake_program,
    };
    Ok(migration
        .items
        .iter()
        .map(|account| mover.migrate(account))
        .collect::<Result<Vec<_>>>()?
        .concat())
}

/// The source vault, the successor smart account and the programs of one stake migration.
struct StakeMover<'a, 'b, 'info> {
    migration: &'a MigrationCall<'b, 'info>,
    clock: &'a AccountInfo<'info>,
    stake_program: &'a AccountInfo<'info>,
}

#[derive(Clone, Copy)]
enum StakeRole {
    Staker = 0,
    Withdrawer = 1,
}

impl<'info> StakeMover<'_, '_, 'info> {
    fn migrate(&self, stake: &AccountInfo<'info>) -> Result<Vec<MigrationOutcome>> {
        let outcomes = |[staker, withdrawer, custodian]: [MigrationResult; 3]| {
            [
                (MigrationAssetKind::StakeStaker, staker),
                (MigrationAssetKind::StakeWithdrawer, withdrawer),
                (MigrationAssetKind::StakeCustodian, custodian),
            ]
            .map(|(kind, result)| MigrationOutcome {
                kind,
                account: stake.key(),
                result,
            })
            .to_vec()
        };
        let meta = if *stake.owner == STAKE_PROGRAM_ID {
            stake_meta(&stake.try_borrow_data()?)
        } else {
            None
        };
        let Some(meta) = meta else {
            return Ok(outcomes([skipped(MigrationSkipReason::Missing); 3]));
        };
        let source_vault = self.migration.source_vault.key();
        let now = Clock::get()?;
        let in_force =
            meta.lockup_unix_timestamp > now.unix_timestamp || meta.lockup_epoch > now.epoch;
        let is_custodian = meta.custodian == source_vault;
        let is_withdrawer = meta.withdrawer == source_vault;

        let staker = if meta.staker == source_vault {
            self.authorize(stake, StakeRole::Staker, false)?;
            moved(0, false)
        } else {
            skipped(MigrationSkipReason::NotAuthority)
        };

        // `SetLockup` needs the custodian while the lockup is in force, else the withdrawer. The
        // successor cannot sign, so the custodian moves first when no lockup is in force.
        let custodian_first = !in_force && is_custodian && is_withdrawer;
        if custodian_first {
            self.set_custodian(stake)?;
        }
        // The vault as custodian signs too, so its own lockup does not block it.
        let withdrawer = match (is_withdrawer, in_force && !is_custodian) {
            (false, _) => skipped(MigrationSkipReason::NotAuthority),
            (true, true) => skipped(MigrationSkipReason::Locked),
            (true, false) => {
                self.authorize(
                    stake,
                    StakeRole::Withdrawer,
                    is_custodian && !custodian_first,
                )?;
                moved(0, false)
            }
        };
        let custodian = match (is_custodian, in_force || custodian_first) {
            (false, _) | (true, false) => skipped(MigrationSkipReason::NotAuthority),
            (true, true) => {
                if !custodian_first {
                    self.set_custodian(stake)?;
                }
                moved(0, false)
            }
        };
        Ok(outcomes([staker, withdrawer, custodian]))
    }

    /// Stake `SetLockup` (bincode: variant 6, `LockupArgs { None, None, Some(successor) }`), signed
    /// by the source vault as the custodian (lockup in force) or the withdrawer (no lockup).
    fn set_custodian(&self, stake: &AccountInfo<'info>) -> Result<()> {
        let source_vault = self.migration.source_vault.clone();
        let data = [
            6u32.to_le_bytes().as_slice(),
            &[0, 0, 1],
            self.migration.smart_account.key.as_ref(),
        ]
        .concat();
        invoke(
            &Instruction {
                program_id: STAKE_PROGRAM_ID,
                accounts: vec![
                    AccountMeta::new(stake.key(), false),
                    AccountMeta::new_readonly(source_vault.key(), true),
                ],
                data,
            },
            &[stake.clone(), source_vault, self.stake_program.clone()],
        )
        .map_err(Into::into)
    }

    /// Stake `Authorize` (bincode: variant 1, new authority, role), signed by the source vault.
    /// The unchecked variant: the successor cannot sign during the source execution.
    fn authorize(&self, stake: &AccountInfo<'info>, role: StakeRole, custodian: bool) -> Result<()> {
        let source_vault = self.migration.source_vault.clone();
        let data = [
            1u32.to_le_bytes().as_slice(),
            self.migration.smart_account.key.as_ref(),
            (role as u32).to_le_bytes().as_slice(),
        ]
        .concat();
        let signer = AccountMeta::new_readonly(source_vault.key(), true);
        let accounts = [
            AccountMeta::new(stake.key(), false),
            AccountMeta::new_readonly(self.clock.key(), false),
            signer.clone(),
        ]
        .into_iter()
        .chain(custodian.then_some(signer))
        .collect();
        invoke(
            &Instruction {
                program_id: STAKE_PROGRAM_ID,
                accounts,
                data,
            },
            &[
                stake.clone(),
                self.clock.clone(),
                source_vault,
                self.stake_program.clone(),
            ],
        )
        .map_err(Into::into)
    }
}
