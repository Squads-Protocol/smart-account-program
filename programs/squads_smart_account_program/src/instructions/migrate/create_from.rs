use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::errors::SmartAccountError;
use crate::events::{
    CreateSmartAccountEvent, CreateSmartAccountFromEvent, LogAuthorityInfo, MigrationSourceVault,
    SmartAccountEvent,
};
use crate::migration::v3::{
    decode_v3_multisig, mirror_v3, LEGACY_V3_PROGRAM_ID, MAX_AUTHORITY_INDEX, SEED_AUTHORITY,
    SEED_SQUAD,
};
use crate::migration::{
    mirror_v4, successor_settings_seed, MirroredSettings, LEGACY_V4_PROGRAM_ID, V4_SEED_PREFIX,
    V4_SEED_VAULT,
};
use crate::program::SquadsSmartAccountProgram;
use crate::state::{
    get_settings_signer_seeds, ProgramConfig, Settings, SEED_PREFIX, SEED_PROGRAM_CONFIG,
    SEED_SETTINGS,
};
use crate::utils::create_account;

use super::common::load_v4_multisig;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct CreateSmartAccountFromV4Args {
    /// The index of the v4 vault that signs. Any vault of the v4 multisig proves its consensus.
    pub vault_index: u8,
    /// Set if the v4 `config_authority` is the v4 vault with this index: the successor then gets
    /// its own smart account with the same index as its settings authority.
    pub config_authority_vault_index: Option<u8>,
    /// The largest creation fee that the v4 members approve. The fee is read at execution.
    pub max_creation_fee: u64,
    /// Memo is used for indexing only.
    pub memo: Option<String>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct CreateSmartAccountFromV3Args {
    /// The index (1 to 256) of the v3 authority that signs. Any authority proves v3 consensus.
    pub authority_index: u32,
    /// The largest creation fee that the v3 members approve. The fee is read at execution.
    pub max_creation_fee: u64,
    /// Memo is used for indexing only.
    pub memo: Option<String>,
}

#[derive(Accounts)]
#[instruction(args: CreateSmartAccountFromV4Args)]
pub struct CreateSmartAccountFromV4<'info> {
    #[account(seeds = [SEED_PREFIX, SEED_PROGRAM_CONFIG], bump)]
    /// Global program config account.
    pub program_config: Account<'info, ProgramConfig>,

    #[account(mut, address = program_config.treasury @ SmartAccountError::InvalidAccount)]
    /// The treasury where the creation fee is transferred to.
    /// CHECK: the address.
    pub treasury: UncheckedAccount<'info>,

    #[account(owner = LEGACY_V4_PROGRAM_ID @ SmartAccountError::IllegalAccountOwner)]
    /// The v4 multisig. Its governance is copied to the successor.
    /// CHECK: the owner here; the discriminator and layout when it is decoded.
    pub source_multisig: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [
            V4_SEED_PREFIX,
            source_multisig.key().as_ref(),
            V4_SEED_VAULT,
            &[args.vault_index],
        ],
        bump,
        seeds::program = LEGACY_V4_PROGRAM_ID,
    )]
    /// A vault of the v4 multisig. Only v4 signs for it, in a vault transaction that the v4
    /// members approved. It pays the rent and the creation fee.
    pub source_vault: Signer<'info>,

    #[account(
        mut,
        seeds = [
            SEED_PREFIX,
            SEED_SETTINGS,
            &successor_settings_seed(&LEGACY_V4_PROGRAM_ID, &source_multisig.key()).to_le_bytes(),
        ],
        bump
    )]
    /// The successor settings. Its seed is a hash of the v4 program and `source_multisig`.
    /// CHECK: the seeds; `create_account` fails if it is in use.
    pub settings: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
    pub program: Program<'info, SquadsSmartAccountProgram>,
}

#[derive(Accounts)]
#[instruction(args: CreateSmartAccountFromV3Args)]
pub struct CreateSmartAccountFromV3<'info> {
    #[account(seeds = [SEED_PREFIX, SEED_PROGRAM_CONFIG], bump)]
    /// Global program config account.
    pub program_config: Account<'info, ProgramConfig>,

    #[account(mut, address = program_config.treasury @ SmartAccountError::InvalidAccount)]
    /// The treasury where the creation fee is transferred to.
    /// CHECK: the address.
    pub treasury: UncheckedAccount<'info>,

    #[account(
        owner = LEGACY_V3_PROGRAM_ID @ SmartAccountError::IllegalAccountOwner,
        constraint = (1..=MAX_AUTHORITY_INDEX).contains(&args.authority_index)
            @ SmartAccountError::MigrationInvalidAuthorityIndex,
    )]
    /// The v3 multisig. Its governance is copied to the successor.
    /// CHECK: the owner here; the discriminator and layout when it is decoded.
    pub source_multisig: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [
            SEED_SQUAD,
            source_multisig.key().as_ref(),
            &args.authority_index.to_le_bytes(),
            SEED_AUTHORITY,
        ],
        bump,
        seeds::program = LEGACY_V3_PROGRAM_ID,
    )]
    /// An authority of the v3 multisig. Only v3 signs for it, in a v3 transaction that the v3
    /// members approved. It pays the rent and the creation fee.
    pub source_vault: Signer<'info>,

    #[account(
        mut,
        seeds = [
            SEED_PREFIX,
            SEED_SETTINGS,
            &successor_settings_seed(&LEGACY_V3_PROGRAM_ID, &source_multisig.key()).to_le_bytes(),
        ],
        bump
    )]
    /// The successor settings. Its seed is a hash of the v3 program and `source_multisig`.
    /// CHECK: the seeds; `create_account` fails if it is in use.
    pub settings: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
    pub program: Program<'info, SquadsSmartAccountProgram>,
}

/// The accounts that both create instructions share.
struct SuccessorAccounts<'a, 'info> {
    program_config: &'a ProgramConfig,
    treasury: AccountInfo<'info>,
    source_multisig: Pubkey,
    source_vault: AccountInfo<'info>,
    settings: AccountInfo<'info>,
    system_program: AccountInfo<'info>,
    program: AccountInfo<'info>,
}

/// Creates the successor settings with the governance `mirror` (rent and fee paid by the source
/// vault), then logs `CreateSmartAccountEvent` and `CreateSmartAccountFromEvent`.
fn create_successor(
    accounts: SuccessorAccounts,
    mirror: MirroredSettings,
    seed: u128,
    bump: u8,
    source: MigrationSourceVault,
    max_creation_fee: u64,
    memo: Option<String>,
) -> Result<()> {
    let settings = Settings {
        seed,
        settings_authority: mirror.settings_authority,
        threshold: mirror.threshold,
        time_lock: mirror.time_lock,
        transaction_index: 0,
        stale_transaction_index: 0,
        // The same presets as `create_smart_account`.
        archival_authority: Some(Pubkey::default()),
        archivable_after: 0,
        bump,
        signers: mirror.signers,
        account_utilization: 0,
        policy_seed: Some(0),
        _reserved2: 0,
    };
    settings.invariant()?;

    let creation_fee = accounts.program_config.smart_account_creation_fee;
    require!(
        creation_fee <= max_creation_fee,
        SmartAccountError::MigrationCreationFeeTooHigh
    );

    let mut signer_seeds = get_settings_signer_seeds(seed);
    signer_seeds.push(vec![bump]);
    create_account(
        &accounts.source_vault,
        &accounts.settings,
        &accounts.system_program,
        &crate::ID,
        &Rent::get()?,
        Settings::size(settings.signers.len()),
        signer_seeds,
    )?;
    settings.try_serialize(&mut &mut accounts.settings.try_borrow_mut_data()?[..])?;

    if creation_fee > 0 {
        system_program::transfer(
            CpiContext::new(
                accounts.system_program.clone(),
                system_program::Transfer {
                    from: accounts.source_vault.clone(),
                    to: accounts.treasury.clone(),
                },
            ),
            creation_fee,
        )?;
    }

    // The settings data is written above, so the log authority passes the discriminator check.
    let log_authority = LogAuthorityInfo {
        authority: accounts.settings.clone(),
        authority_seeds: get_settings_signer_seeds(seed),
        bump,
        program: accounts.program,
    };
    let settings_pubkey = accounts.settings.key();
    SmartAccountEvent::CreateSmartAccountEvent(CreateSmartAccountEvent {
        new_settings_pubkey: settings_pubkey,
        new_settings_content: settings,
    })
    .log(&log_authority)?;
    SmartAccountEvent::CreateSmartAccountFromEvent(CreateSmartAccountFromEvent {
        settings_pubkey,
        source_multisig: accounts.source_multisig,
        source,
        source_vault: accounts.source_vault.key(),
        creation_fee,
        memo,
    })
    .log(&log_authority)
}

impl<'info> CreateSmartAccountFromV4<'info> {
    fn successor_accounts(&self) -> SuccessorAccounts<'_, 'info> {
        SuccessorAccounts {
            program_config: &self.program_config,
            treasury: self.treasury.to_account_info(),
            source_multisig: self.source_multisig.key(),
            source_vault: self.source_vault.to_account_info(),
            settings: self.settings.to_account_info(),
            system_program: self.system_program.to_account_info(),
            program: self.program.to_account_info(),
        }
    }

    /// Creates the successor of a v4 multisig, with the same governance.
    pub fn create_smart_account_from_v4(
        ctx: Context<'_, '_, 'info, 'info, Self>,
        args: CreateSmartAccountFromV4Args,
    ) -> Result<()> {
        let source_key = ctx.accounts.source_multisig.key();
        let source = load_v4_multisig(&ctx.accounts.source_multisig)?;
        let mirror = mirror_v4(
            &source,
            &source_key,
            &ctx.accounts.settings.key(),
            args.config_authority_vault_index,
        )?;
        create_successor(
            ctx.accounts.successor_accounts(),
            mirror,
            successor_settings_seed(&LEGACY_V4_PROGRAM_ID, &source_key),
            ctx.bumps.settings,
            MigrationSourceVault::V4 {
                vault_index: args.vault_index,
            },
            args.max_creation_fee,
            args.memo,
        )
    }
}

impl<'info> CreateSmartAccountFromV3<'info> {
    fn successor_accounts(&self) -> SuccessorAccounts<'_, 'info> {
        SuccessorAccounts {
            program_config: &self.program_config,
            treasury: self.treasury.to_account_info(),
            source_multisig: self.source_multisig.key(),
            source_vault: self.source_vault.to_account_info(),
            settings: self.settings.to_account_info(),
            system_program: self.system_program.to_account_info(),
            program: self.program.to_account_info(),
        }
    }

    /// Creates the successor of a v3 multisig: the v3 members with every permission, the v3
    /// threshold, no time lock and no settings authority.
    pub fn create_smart_account_from_v3(
        ctx: Context<'_, '_, 'info, 'info, Self>,
        args: CreateSmartAccountFromV3Args,
    ) -> Result<()> {
        let source_key = ctx.accounts.source_multisig.key();
        let source = decode_v3_multisig(
            ctx.accounts.source_multisig.owner,
            &ctx.accounts.source_multisig.try_borrow_data()?,
        )
        .ok_or_else(|| error!(SmartAccountError::InvalidAccount))?;
        create_successor(
            ctx.accounts.successor_accounts(),
            mirror_v3(&source),
            successor_settings_seed(&LEGACY_V3_PROGRAM_ID, &source_key),
            ctx.bumps.settings,
            MigrationSourceVault::V3 {
                authority_index: args.authority_index,
            },
            args.max_creation_fee,
            args.memo,
        )
    }
}
