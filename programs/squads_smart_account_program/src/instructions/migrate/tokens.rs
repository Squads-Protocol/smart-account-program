use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::program::invoke;

use super::common::*;
use crate::errors::SmartAccountError;
use crate::events::{MigrationAssetKind, MigrationOutcome, MigrationScope, MigrationSkipReason};
use crate::migration::token::{
    close_account_data, read_mint, read_token_account, transfer_checked_data, MintState,
    TokenAccountState,
};
use crate::migration::{
    get_associated_token_address, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,
    TOKEN_PROGRAM_ID,
};

/// The accounts of each token: source token account, mint, destination (the successor ATA).
pub const MIGRATE_TOKEN_ACCOUNTS: usize = 3;

/// Token or Token-2022.
pub(crate) fn is_token_program(key: &Pubkey) -> bool {
    *key == TOKEN_PROGRAM_ID || *key == TOKEN_2022_PROGRAM_ID
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct MigrateV4TokensArgs {
    /// The v4 vault index. Every v4 migrate instruction starts its arguments with this field.
    pub vault_index: u8,
    /// Set if the v4 `config_authority` is the v4 vault with this index.
    pub config_authority_vault_index: Option<u8>,
    /// Close each source token account after the transfer. Its rent goes to the successor.
    pub close_source: bool,
    /// Memo is used for indexing only.
    pub memo: Option<String>,
}

#[derive(Accounts)]
pub struct MigrateV4Tokens<'info> {
    pub migration: MigrationAccountsV4<'info>,

    #[account(constraint = is_token_program(token_program.key) @ SmartAccountError::InvalidAccount)]
    /// Token or Token-2022: one token program for each call.
    /// CHECK: the address.
    pub token_program: UncheckedAccount<'info>,

    #[account(address = ASSOCIATED_TOKEN_PROGRAM_ID @ SmartAccountError::InvalidAccount)]
    /// CHECK: the address.
    pub associated_token_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
    // `remaining_accounts`: for each token, the source token account (writable), the mint and
    // the destination (writable).
}

impl<'info> MigrateV4Tokens<'info> {
    /// Moves the whole balance of each token account at execution time to the successor's
    /// associated token account. A token with nothing to move is skipped.
    pub fn migrate_v4_tokens(
        ctx: Context<'_, '_, 'info, 'info, Self>,
        args: MigrateV4TokensArgs,
    ) -> Result<()> {
        let accounts = &ctx.accounts;
        let migration = accounts.migration.begin(
            ctx.remaining_accounts,
            MIGRATE_TOKEN_ACCOUNTS,
            args.vault_index,
            args.config_authority_vault_index,
        )?;
        let programs = TokenPrograms {
            token: accounts.token_program.to_account_info(),
            associated_token: accounts.associated_token_program.to_account_info(),
            system: accounts.system_program.to_account_info(),
        };
        let outcomes = migrate_tokens(&migration, &programs, args.close_source)?;
        migration.emit(MigrationScope::Tokens, outcomes, args.memo)
    }
}

/// The programs that a token move calls: Token or Token-2022, the ATA program, System.
pub(crate) struct TokenPrograms<'info> {
    pub token: AccountInfo<'info>,
    pub associated_token: AccountInfo<'info>,
    pub system: AccountInfo<'info>,
}

/// Moves each token item (`MIGRATE_TOKEN_ACCOUNTS` accounts) of `migration`.
pub(crate) fn migrate_tokens<'info>(
    migration: &MigrationCall<'_, 'info>,
    programs: &TokenPrograms<'info>,
    close_source: bool,
) -> Result<Vec<MigrationOutcome>> {
    migration
        .items
        .chunks_exact(MIGRATE_TOKEN_ACCOUNTS)
        .map(|item| migrate_token(migration, programs, item, close_source))
        .collect()
}

/// `None` if `info` is not an initialized token account of `token_program`.
pub(crate) fn token_account_state(
    info: &AccountInfo,
    token_program: &Pubkey,
) -> Option<TokenAccountState> {
    if info.owner != token_program {
        return None;
    }
    read_token_account(&info.try_borrow_data().ok()?)
}

/// `None` if `info` is not an initialized mint of `token_program`.
pub(crate) fn mint_state(info: &AccountInfo, token_program: &Pubkey) -> Option<MintState> {
    if info.owner != token_program {
        return None;
    }
    read_mint(&info.try_borrow_data().ok()?).map(|mint| mint.state())
}

fn migrate_token<'info>(
    migration: &MigrationCall<'_, 'info>,
    programs: &TokenPrograms<'info>,
    item: &[AccountInfo<'info>],
    close_source: bool,
) -> Result<MigrationOutcome> {
    let [source, mint, destination] = item else {
        return err!(SmartAccountError::MigrationInvalidAssetAccounts);
    };
    let token_program = programs.token.key();
    let source_vault = migration.source_vault.key();
    require_keys_eq!(
        *destination.key,
        get_associated_token_address(migration.smart_account.key, mint.key, &token_program),
        SmartAccountError::MigrationInvalidAssetAccounts
    );
    let outcome = |result| MigrationOutcome {
        kind: MigrationAssetKind::Token,
        account: source.key(),
        result,
    };

    let Some(state) = token_account_state(source, &token_program) else {
        return Ok(outcome(skipped(MigrationSkipReason::Missing)));
    };
    require_keys_eq!(
        state.mint,
        mint.key(),
        SmartAccountError::MigrationInvalidAssetAccounts
    );
    // A closed mint (Token-2022 close authority) leaves nothing to move.
    let Some(mint_state) = mint_state(mint, &token_program) else {
        return Ok(outcome(skipped(MigrationSkipReason::Missing)));
    };
    if state.owner != source_vault {
        return Ok(outcome(skipped(MigrationSkipReason::NotAuthority)));
    }
    if state.frozen {
        return Ok(outcome(skipped(MigrationSkipReason::Frozen)));
    }
    // A vault signs only in CPIs, so it cannot turn on a CPI guard; the check is a safety net.
    if state.cpi_guard || mint_state.unsupported {
        return Ok(outcome(skipped(MigrationSkipReason::Unsupported)));
    }

    let tokens = state.amount;
    let close = close_source
        && state.withheld == 0
        && state.confidential_closable
        && state
            .close_authority
            .map_or(true, |authority| authority == source_vault);
    if tokens == 0 && !close {
        return Ok(outcome(skipped(MigrationSkipReason::Empty)));
    }
    if tokens > 0 {
        let destination_frozen = token_account_state(destination, &token_program)
            .map_or(mint_state.default_frozen, |destination| destination.frozen);
        if destination_frozen {
            return Ok(outcome(skipped(MigrationSkipReason::Frozen)));
        }
        create_associated_token_account(migration, programs, destination, mint)?;
        let transfer = Instruction {
            program_id: token_program,
            accounts: vec![
                AccountMeta::new(source.key(), false),
                AccountMeta::new_readonly(mint.key(), false),
                AccountMeta::new(destination.key(), false),
                AccountMeta::new_readonly(source_vault, true),
            ],
            data: transfer_checked_data(tokens, mint_state.decimals),
        };
        invoke(
            &transfer,
            &[
                source.clone(),
                mint.clone(),
                destination.clone(),
                migration.source_vault.clone(),
                programs.token.clone(),
            ],
        )?;
    }
    if close {
        let close_account = Instruction {
            program_id: token_program,
            accounts: vec![
                AccountMeta::new(source.key(), false),
                AccountMeta::new(migration.smart_account.key(), false),
                AccountMeta::new_readonly(source_vault, true),
            ],
            data: close_account_data(),
        };
        invoke(
            &close_account,
            &[
                source.clone(),
                migration.smart_account.clone(),
                migration.source_vault.clone(),
                programs.token.clone(),
            ],
        )?;
    }
    Ok(outcome(moved(tokens, close)))
}

/// ATA `CreateIdempotent` (instruction data `[1]`), paid by the source vault.
fn create_associated_token_account<'info>(
    migration: &MigrationCall<'_, 'info>,
    programs: &TokenPrograms<'info>,
    destination: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
) -> Result<()> {
    let instruction = Instruction {
        program_id: ASSOCIATED_TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(migration.source_vault.key(), true),
            AccountMeta::new(destination.key(), false),
            AccountMeta::new_readonly(migration.smart_account.key(), false),
            AccountMeta::new_readonly(mint.key(), false),
            AccountMeta::new_readonly(programs.system.key(), false),
            AccountMeta::new_readonly(programs.token.key(), false),
        ],
        data: vec![1],
    };
    invoke(
        &instruction,
        &[
            migration.source_vault.clone(),
            destination.clone(),
            migration.smart_account.clone(),
            mint.clone(),
            programs.system.clone(),
            programs.token.clone(),
            programs.associated_token.clone(),
        ],
    )
    .map_err(Into::into)
}
