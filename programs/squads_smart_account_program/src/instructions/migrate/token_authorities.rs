use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::program::invoke;

use super::common::*;
use super::tokens::is_token_program;
use crate::errors::SmartAccountError;
use crate::events::{MigrationAssetKind, MigrationOutcome, MigrationScope, MigrationSkipReason};
use crate::migration::get_associated_token_address;
use crate::migration::token::{
    metadata_update_authority_data, read_mint, read_token_account, set_authority_data,
    TokenAuthorityKind,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct MigrateV4TokenAuthoritiesArgs {
    /// The v4 vault index. Every v4 migrate instruction starts its arguments with this field.
    pub vault_index: u8,
    /// Set if the v4 `config_authority` is the v4 vault with this index.
    pub config_authority_vault_index: Option<u8>,
    /// One authority for each remaining account (the token account or the mint), in order.
    pub items: Vec<TokenAuthorityKind>,
    /// Memo is used for indexing only.
    pub memo: Option<String>,
}

#[derive(Accounts)]
pub struct MigrateV4TokenAuthorities<'info> {
    pub migration: MigrationAccountsV4<'info>,

    #[account(constraint = is_token_program(token_program.key) @ SmartAccountError::InvalidAccount)]
    /// Token or Token-2022: one token program for each call.
    /// CHECK: the address.
    pub token_program: UncheckedAccount<'info>,
    // `remaining_accounts`: one writable account for each item (the token account or the mint).
}

/// What the program finds before an authority change.
enum Current {
    Authority(Option<Pubkey>),
    Skip(MigrationSkipReason),
}

impl<'info> MigrateV4TokenAuthorities<'info> {
    /// Moves token authorities that the v4 vault holds to the successor smart account. An
    /// authority that the vault does not hold, or that does not exist, is skipped.
    pub fn migrate_v4_token_authorities(
        ctx: Context<'_, '_, 'info, 'info, Self>,
        args: MigrateV4TokenAuthoritiesArgs,
    ) -> Result<()> {
        let accounts = &ctx.accounts;
        let migration = accounts.migration.begin(
            ctx.remaining_accounts,
            1,
            args.vault_index,
            args.config_authority_vault_index,
        )?;
        let outcomes = migrate_token_authorities(
            &migration,
            &accounts.token_program.to_account_info(),
            &args.items,
        )?;
        migration.emit(MigrationScope::TokenAuthorities, outcomes, args.memo)
    }
}

/// Moves the authority `kinds[i]` of each item account `i` (the token account or the mint) from
/// the source vault to the successor smart account.
pub(crate) fn migrate_token_authorities<'info>(
    migration: &MigrationCall<'_, 'info>,
    token_program: &AccountInfo<'info>,
    kinds: &[TokenAuthorityKind],
) -> Result<Vec<MigrationOutcome>> {
    require_eq!(
        migration.items.len(),
        kinds.len(),
        SmartAccountError::MigrationInvalidAssetAccounts
    );
    migration
        .items
        .iter()
        .zip(kinds)
        .map(|(account, kind)| migrate_authority(migration, token_program, account, *kind))
        .collect()
}

fn migrate_authority<'info>(
    migration: &MigrationCall<'_, 'info>,
    token_program: &AccountInfo<'info>,
    account: &AccountInfo<'info>,
    kind: TokenAuthorityKind,
) -> Result<MigrationOutcome> {
    let outcome = |result| MigrationOutcome {
        kind: MigrationAssetKind::TokenAuthority(kind),
        account: account.key(),
        result,
    };
    let source_vault = migration.source_vault.key();
    match current(account, kind, token_program.key) {
        Current::Skip(reason) => return Ok(outcome(skipped(reason))),
        Current::Authority(authority) if authority != Some(source_vault) => {
            return Ok(outcome(skipped(MigrationSkipReason::NotAuthority)))
        }
        Current::Authority(_) => {}
    }
    let new_authority = migration.smart_account.key();
    let data = kind.authority_type().map_or_else(
        || metadata_update_authority_data(&new_authority),
        |authority_type| set_authority_data(authority_type, &new_authority),
    );
    let instruction = Instruction {
        program_id: token_program.key(),
        accounts: vec![
            AccountMeta::new(account.key(), false),
            AccountMeta::new_readonly(source_vault, true),
        ],
        data,
    };
    invoke(
        &instruction,
        &[
            account.clone(),
            migration.source_vault.clone(),
            token_program.clone(),
        ],
    )?;
    Ok(outcome(moved(0, false)))
}

/// The current holder of `kind` on `account`, or why there is nothing to move.
fn current(account: &AccountInfo, kind: TokenAuthorityKind, token_program: &Pubkey) -> Current {
    if account.owner != token_program {
        return Current::Skip(MigrationSkipReason::Missing);
    }
    let Ok(data) = account.try_borrow_data() else {
        return Current::Skip(MigrationSkipReason::Missing);
    };
    match kind {
        TokenAuthorityKind::AccountOwner | TokenAuthorityKind::CloseAccount => {
            let Some(state) = read_token_account(&data) else {
                return Current::Skip(MigrationSkipReason::Missing);
            };
            if kind == TokenAuthorityKind::CloseAccount {
                return Current::Authority(state.close_authority);
            }
            // An associated token account belongs to its owner by its address; Token-2022
            // associated token accounts also have `ImmutableOwner`.
            let associated =
                get_associated_token_address(&state.owner, &state.mint, token_program)
                    == *account.key;
            if associated || state.immutable_owner {
                Current::Skip(MigrationSkipReason::Unsupported)
            } else {
                Current::Authority(Some(state.owner))
            }
        }
        _ => read_mint(&data)
            .and_then(|mint| mint.authority(kind))
            .map_or(
                Current::Skip(MigrationSkipReason::Missing),
                Current::Authority,
            ),
    }
}
