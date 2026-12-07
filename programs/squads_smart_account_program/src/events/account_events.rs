use crate::{
    consensus_trait::ConsensusAccountType, migration::token::TokenAuthorityKind, state::SettingsAction, LimitedSettingsAction, Policy,
    PolicyPayload, Proposal, Settings, SettingsTransaction, SmartAccountCompiledInstruction,
    SpendingLimit, Transaction,
};
use anchor_lang::prelude::*;
use borsh::{BorshDeserialize, BorshSerialize};

#[derive(BorshSerialize, BorshDeserialize)]
pub struct CreateSmartAccountEvent {
    pub new_settings_pubkey: Pubkey,
    pub new_settings_content: Settings,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct SynchronousTransactionEventV2 {
    pub consensus_account: Pubkey,
    pub consensus_account_type: ConsensusAccountType,
    pub signers: Vec<Pubkey>,
    pub payload: SynchronousTransactionEventPayload,
    pub instruction_accounts: Vec<Pubkey>,
}
#[derive(BorshSerialize, BorshDeserialize)]
pub enum SynchronousTransactionEventPayload {
    TransactionPayload {
        account_index: u8,
        instructions: Vec<SmartAccountCompiledInstruction>,
    },
    PolicyPayload {
        policy_payload: PolicyPayload,
    },
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct SynchronousTransactionEvent {
    pub settings_pubkey: Pubkey,
    pub account_index: u8,
    pub signers: Vec<Pubkey>,
    pub instructions: Vec<SmartAccountCompiledInstruction>,
    pub instruction_accounts: Vec<Pubkey>,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct SynchronousSettingsTransactionEvent {
    pub settings_pubkey: Pubkey,
    pub signers: Vec<Pubkey>,
    pub settings: Settings,
    pub changes: Vec<SettingsAction>,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct AddSpendingLimitEvent {
    pub settings_pubkey: Pubkey,
    pub spending_limit_pubkey: Pubkey,
    pub spending_limit: SpendingLimit,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct RemoveSpendingLimitEvent {
    pub settings_pubkey: Pubkey,
    pub spending_limit_pubkey: Pubkey,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct PolicyEvent {
    pub event_type: PolicyEventType,
    pub settings_pubkey: Pubkey,
    pub policy_pubkey: Pubkey,
    pub policy: Option<Policy>,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub enum PolicyEventType {
    Create,
    Update,
    UpdateDuringExecution,
    Remove,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct UseSpendingLimitEvent {
    pub settings_pubkey: Pubkey,
    pub spending_limit_pubkey: Pubkey,
    pub smart_account: Pubkey,
    pub smart_account_token_account: Pubkey,
    pub destination: Pubkey,
    pub destination_token_account: Pubkey,
    pub signer: Pubkey,
    pub mint: Pubkey,
    pub mint_decimals: u8,
    pub amount: u64,
    pub spending_limit: SpendingLimit,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct AuthoritySettingsEvent {
    pub settings: Settings,
    pub settings_pubkey: Pubkey,
    pub authority: Pubkey,
    pub change: SettingsAction,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct AuthorityChangeEvent {
    pub settings: Settings,
    pub settings_pubkey: Pubkey,
    pub authority: Pubkey,
    pub new_authority: Option<Pubkey>,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct TransactionEvent {
    pub consensus_account: Pubkey,
    pub consensus_account_type: ConsensusAccountType,
    pub event_type: TransactionEventType,
    pub transaction_pubkey: Pubkey,
    pub transaction_index: u64,
    pub signer: Option<Pubkey>,
    pub memo: Option<String>,
    pub transaction_content: Option<TransactionContent>,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub enum TransactionContent {
    Transaction(Transaction),
    SettingsTransaction {
        settings: Settings,
        transaction: SettingsTransaction,
        changes: Vec<SettingsAction>,
    },
}

#[derive(BorshSerialize, BorshDeserialize)]
pub enum TransactionEventType {
    Create,
    Execute,
    Close,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct ProposalEvent {
    pub consensus_account: Pubkey,
    pub consensus_account_type: ConsensusAccountType,
    pub event_type: ProposalEventType,
    pub proposal_pubkey: Pubkey,
    pub transaction_index: u64,
    pub signer: Option<Pubkey>,
    pub memo: Option<String>,
    pub proposal: Option<Proposal>,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub enum ProposalEventType {
    Create,
    Approve,
    Reject,
    Cancel,
    Execute,
    Close,
}

#[derive(BorshSerialize, BorshDeserialize)]
pub struct SettingsChangePolicyEvent {
    pub settings_pubkey: Pubkey,
    pub settings: Settings,
    pub changes: Vec<LimitedSettingsAction>,
}

/// A successor smart account was created from a v4 or v3 multisig. Emitted after the
/// `CreateSmartAccountEvent` of the same smart account.
#[derive(BorshSerialize, BorshDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct CreateSmartAccountFromEvent {
    pub settings_pubkey: Pubkey,
    pub source_multisig: Pubkey,
    pub source: MigrationSourceVault,
    pub source_vault: Pubkey,
    pub creation_fee: u64,
    pub memo: Option<String>,
}

/// The lineage of a migration and the index of the source vault that signed.
#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationSourceVault {
    /// A v4 vault; the successor smart account has the same index.
    V4 { vault_index: u8 },
    /// A v3 authority; the successor smart account index is `authority_index - 1`.
    V3 { authority_index: u32 },
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationAssetKind {
    Sol,
    Token,
    TokenAuthority(TokenAuthorityKind),
    StakeStaker,
    StakeWithdrawer,
    StakeCustodian,
    VoteWithdrawer,
    UpgradeAuthority,
}

/// The `migrate_*` instruction class that emitted a `MigrationEvent`.
#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationScope {
    Sol,
    Tokens,
    TokenAuthorities,
    Stakes,
    VoteAccounts,
    Programs,
}

/// Why a `migrate_*` instruction moved nothing for an asset. A skip is not an error.
#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationSkipReason {
    /// Zero balance (or zero after `keep`).
    Empty,
    /// The account does not exist, or has another owner program or layout.
    Missing,
    /// The source vault does not hold the authority (for example, it moved already).
    NotAuthority,
    /// The source or destination token account is frozen.
    Frozen,
    /// A stake lockup is in force, so the withdrawer cannot change.
    Locked,
    /// The asset cannot move through a CPI (transfer hook, non-transferable or paused mint).
    Unsupported,
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationResult {
    /// `amount` is 0 for authorities. `closed`: the source token account was closed.
    Moved { amount: u64, closed: bool },
    Skipped(MigrationSkipReason),
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct MigrationOutcome {
    pub kind: MigrationAssetKind,
    /// The source token account, mint, stake, vote or program data account; the source vault
    /// for SOL.
    pub account: Pubkey,
    pub result: MigrationResult,
}

/// One `migrate_*` call from `source_vault` (a v4 vault or a v3 authority) to the successor
/// `smart_account`: one outcome per asset (three per stake account).
#[derive(BorshSerialize, BorshDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct MigrationEvent {
    pub scope: MigrationScope,
    pub settings_pubkey: Pubkey,
    pub source_multisig: Pubkey,
    pub source: MigrationSourceVault,
    /// The index of the successor `smart_account`.
    pub account_index: u8,
    pub source_vault: Pubkey,
    pub smart_account: Pubkey,
    pub outcomes: Vec<MigrationOutcome>,
    pub memo: Option<String>,
}
