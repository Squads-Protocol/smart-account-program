//! Reads Token and Token-2022 accounts and mints, and encodes the token instructions that a
//! migration calls. The reader follows the Token-2022 layout: base state, zero padding to 165
//! bytes, the account type byte, then TLV extensions (u16 type, u16 length, value).

use anchor_lang::prelude::*;

const MINT_LEN: usize = 82;
const ACCOUNT_LEN: usize = 165;
/// The SPL Token multisig size: never a mint or token account with extensions.
const MULTISIG_LEN: usize = 355;
const ACCOUNT_TYPE_MINT: u8 = 1;
const ACCOUNT_TYPE_ACCOUNT: u8 = 2;

/// Token-2022 `ExtensionType` values that the migration reads.
mod extension {
    pub const TRANSFER_FEE_CONFIG: u16 = 1;
    pub const TRANSFER_FEE_AMOUNT: u16 = 2;
    pub const MINT_CLOSE_AUTHORITY: u16 = 3;
    pub const CONFIDENTIAL_TRANSFER_MINT: u16 = 4;
    pub const CONFIDENTIAL_TRANSFER_ACCOUNT: u16 = 5;
    pub const DEFAULT_ACCOUNT_STATE: u16 = 6;
    pub const IMMUTABLE_OWNER: u16 = 7;
    pub const NON_TRANSFERABLE: u16 = 9;
    pub const INTEREST_BEARING_CONFIG: u16 = 10;
    pub const CPI_GUARD: u16 = 11;
    pub const PERMANENT_DELEGATE: u16 = 12;
    pub const TRANSFER_HOOK: u16 = 14;
    pub const CONFIDENTIAL_TRANSFER_FEE_CONFIG: u16 = 16;
    pub const CONFIDENTIAL_TRANSFER_FEE_AMOUNT: u16 = 17;
    pub const METADATA_POINTER: u16 = 18;
    pub const TOKEN_METADATA: u16 = 19;
    pub const GROUP_POINTER: u16 = 20;
    pub const GROUP_MEMBER_POINTER: u16 = 22;
    pub const SCALED_UI_AMOUNT: u16 = 25;
    pub const PAUSABLE: u16 = 26;
    pub const PERMISSIONED_BURN: u16 = 28;
}

/// Token instruction tags (the same in Token and Token-2022).
const TRANSFER_CHECKED: u8 = 12;
const CLOSE_ACCOUNT: u8 = 9;
const SET_AUTHORITY: u8 = 6;

/// `sha256("spl_token_metadata_interface:update_the_authority")[..8]`.
pub const METADATA_UPDATE_AUTHORITY_DISCRIMINATOR: [u8; 8] =
    [0xd7, 0xe4, 0xa6, 0xe4, 0x54, 0x64, 0x56, 0x7b];

/// An authority that a source vault can hold over a token account or a mint. The first 18 values
/// are the Token-2022 `AuthorityType` values, in the same order; Token supports the first four.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenAuthorityKind {
    MintTokens,
    FreezeAccount,
    /// The owner of a token account that is not an associated token account.
    AccountOwner,
    CloseAccount,
    TransferFeeConfig,
    WithheldWithdraw,
    CloseMint,
    InterestRate,
    PermanentDelegate,
    ConfidentialTransferMint,
    TransferHookProgramId,
    ConfidentialTransferFeeConfig,
    MetadataPointer,
    GroupPointer,
    GroupMemberPointer,
    ScaledUiAmount,
    Pause,
    PermissionedBurn,
    /// The update authority of the Token-2022 metadata stored in the mint.
    MetadataUpdate,
}

impl TokenAuthorityKind {
    /// The token `SetAuthority` type; `None` for the metadata update authority.
    pub fn authority_type(self) -> Option<u8> {
        match self {
            Self::MetadataUpdate => None,
            kind => Some(kind as u8),
        }
    }
}

/// The value of extension `kind` in `tlv`, or `None` if it is not there. Like Token-2022, the
/// search stops at the first `Uninitialized` (0) entry.
fn find_extension(tlv: &[u8], kind: u16) -> Option<&[u8]> {
    let mut start = 0usize;
    loop {
        let header = tlv.get(start..start.checked_add(4)?)?;
        let entry_type = u16::from_le_bytes([header[0], header[1]]);
        let length = usize::from(u16::from_le_bytes([header[2], header[3]]));
        let value_start = start + 4;
        let value_end = value_start.checked_add(length)?;
        if entry_type == kind {
            return tlv.get(value_start..value_end);
        }
        if entry_type == 0 {
            return None;
        }
        start = value_end;
    }
}

/// Splits `data` into its base state and its TLV data (empty without extensions). `None` for a
/// bad size, nonzero padding or another account type.
fn split_state(data: &[u8], base_len: usize, account_type: u8) -> Option<(&[u8], &[u8])> {
    if data.len() == base_len {
        return Some((data, &[]));
    }
    if data.len() <= ACCOUNT_LEN || data.len() == MULTISIG_LEN {
        return None;
    }
    let (base, rest) = data.split_at(base_len);
    let (padding, rest) = rest.split_at(ACCOUNT_LEN - base_len);
    if padding.iter().any(|byte| *byte != 0) || rest.first() != Some(&account_type) {
        return None;
    }
    Some((base, &rest[1..]))
}

fn key_at(data: &[u8], start: usize) -> Option<Pubkey> {
    Pubkey::try_from(data.get(start..start + 32)?).ok()
}

/// A Token-2022 `OptionalNonZeroPubkey`: all zeros is `None`.
fn optional_key_at(data: &[u8], start: usize) -> Option<Option<Pubkey>> {
    key_at(data, start).map(|key| (key != Pubkey::default()).then_some(key))
}

/// A `COption<Pubkey>`: a u32 tag (0 or 1), then the key.
fn coption_key_at(data: &[u8], start: usize) -> Option<Option<Pubkey>> {
    match u32::from_le_bytes(data.get(start..start + 4)?.try_into().ok()?) {
        0 => Some(None),
        1 => key_at(data, start + 4).map(Some),
        _ => None,
    }
}

fn u64_at(data: &[u8], start: usize) -> Option<u64> {
    Some(u64::from_le_bytes(data.get(start..start + 8)?.try_into().ok()?))
}

fn is_zero(data: &[u8], range: std::ops::Range<usize>) -> bool {
    data.get(range)
        .map_or(false, |bytes| bytes.iter().all(|byte| *byte == 0))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TokenAccountState {
    pub mint: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub frozen: bool,
    pub close_authority: Option<Pubkey>,
    /// Transfer fees withheld in the account: `CloseAccount` fails while there are any.
    pub withheld: u64,
    pub cpi_guard: bool,
    pub immutable_owner: bool,
    /// Token-2022 `CloseAccount` accepts the account: no confidential balance and no confidential
    /// withheld fee. The migration does not move confidential balances.
    pub confidential_closable: bool,
}

/// `None` if `data` is not an initialized token account.
pub fn read_token_account(data: &[u8]) -> Option<TokenAccountState> {
    let (base, tlv) = split_state(data, ACCOUNT_LEN, ACCOUNT_TYPE_ACCOUNT)?;
    let frozen = match base.get(108)? {
        1 => false,
        2 => true,
        _ => return None,
    };
    // The delegate and `is_native` options must be well formed, as Token-2022 unpacks them.
    coption_key_at(base, 72)?;
    if !matches!(u32::from_le_bytes(base.get(109..113)?.try_into().ok()?), 0 | 1) {
        return None;
    }
    let confidential_closable = find_extension(tlv, extension::CONFIDENTIAL_TRANSFER_ACCOUNT)
        .map_or(true, |value| is_zero(value, 33..225))
        && find_extension(tlv, extension::CONFIDENTIAL_TRANSFER_FEE_AMOUNT)
            .map_or(true, |value| is_zero(value, 0..64));
    Some(TokenAccountState {
        mint: key_at(base, 0)?,
        owner: key_at(base, 32)?,
        amount: u64_at(base, 64)?,
        frozen,
        close_authority: coption_key_at(base, 129)?,
        withheld: find_extension(tlv, extension::TRANSFER_FEE_AMOUNT)
            .and_then(|value| u64_at(value, 0))
            .unwrap_or(0),
        cpi_guard: find_extension(tlv, extension::CPI_GUARD)
            .map_or(false, |value| value.first().map_or(false, |lock| *lock != 0)),
        immutable_owner: find_extension(tlv, extension::IMMUTABLE_OWNER).is_some(),
        confidential_closable,
    })
}

/// An initialized mint: its base state and its TLV data.
pub struct MintData<'a> {
    base: &'a [u8],
    tlv: &'a [u8],
}

/// `None` if `data` is not an initialized mint.
pub fn read_mint(data: &[u8]) -> Option<MintData> {
    let (base, tlv) = split_state(data, MINT_LEN, ACCOUNT_TYPE_MINT)?;
    if *base.get(45)? != 1 {
        return None;
    }
    coption_key_at(base, 0)?;
    coption_key_at(base, 46)?;
    Some(MintData { base, tlv })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MintState {
    pub decimals: u8,
    /// A transfer hook, non-transferable or paused: no plain transfer through a CPI.
    pub unsupported: bool,
    /// New token accounts start frozen.
    pub default_frozen: bool,
}

impl MintData<'_> {
    pub fn state(&self) -> MintState {
        let transfer_hook = find_extension(self.tlv, extension::TRANSFER_HOOK)
            .and_then(|value| optional_key_at(value, 32))
            .map_or(false, |program| program.is_some());
        let paused = find_extension(self.tlv, extension::PAUSABLE)
            .and_then(|value| value.get(32))
            .map_or(false, |paused| *paused != 0);
        let non_transferable = find_extension(self.tlv, extension::NON_TRANSFERABLE).is_some();
        MintState {
            decimals: self.base[44],
            unsupported: transfer_hook || paused || non_transferable,
            default_frozen: find_extension(self.tlv, extension::DEFAULT_ACCOUNT_STATE)
                .and_then(|value| value.first())
                .map_or(false, |state| *state == 2),
        }
    }

    /// The holder of a mint authority; `None` if the mint does not have the extension or `kind`
    /// is a token account authority.
    pub fn authority(&self, kind: TokenAuthorityKind) -> Option<Option<Pubkey>> {
        use extension as E;
        use TokenAuthorityKind as K;
        let (extension, offset) = match kind {
            K::MintTokens => return coption_key_at(self.base, 0),
            K::FreezeAccount => return coption_key_at(self.base, 46),
            K::AccountOwner | K::CloseAccount => return None,
            K::TransferFeeConfig => (E::TRANSFER_FEE_CONFIG, 0),
            K::WithheldWithdraw => (E::TRANSFER_FEE_CONFIG, 32),
            K::CloseMint => (E::MINT_CLOSE_AUTHORITY, 0),
            K::InterestRate => (E::INTEREST_BEARING_CONFIG, 0),
            K::PermanentDelegate => (E::PERMANENT_DELEGATE, 0),
            K::ConfidentialTransferMint => (E::CONFIDENTIAL_TRANSFER_MINT, 0),
            K::TransferHookProgramId => (E::TRANSFER_HOOK, 0),
            K::ConfidentialTransferFeeConfig => (E::CONFIDENTIAL_TRANSFER_FEE_CONFIG, 0),
            K::MetadataPointer => (E::METADATA_POINTER, 0),
            K::GroupPointer => (E::GROUP_POINTER, 0),
            K::GroupMemberPointer => (E::GROUP_MEMBER_POINTER, 0),
            K::ScaledUiAmount => (E::SCALED_UI_AMOUNT, 0),
            K::Pause => (E::PAUSABLE, 0),
            K::PermissionedBurn => (E::PERMISSIONED_BURN, 0),
            K::MetadataUpdate => (E::TOKEN_METADATA, 0),
        };
        optional_key_at(find_extension(self.tlv, extension)?, offset)
    }
}

/// `TransferChecked`: accounts source, mint, destination, authority (signer).
pub fn transfer_checked_data(amount: u64, decimals: u8) -> Vec<u8> {
    [&[TRANSFER_CHECKED][..], &amount.to_le_bytes(), &[decimals]].concat()
}

/// `CloseAccount`: accounts account, destination, owner (signer).
pub fn close_account_data() -> Vec<u8> {
    vec![CLOSE_ACCOUNT]
}

/// `SetAuthority` to `new_authority`: accounts account or mint, current authority (signer).
pub fn set_authority_data(authority_type: u8, new_authority: &Pubkey) -> Vec<u8> {
    [&[SET_AUTHORITY, authority_type, 1][..], new_authority.as_ref()].concat()
}

/// Token metadata `UpdateAuthority`: accounts metadata (the mint), update authority (signer).
pub fn metadata_update_authority_data(new_authority: &Pubkey) -> Vec<u8> {
    [&METADATA_UPDATE_AUTHORITY_DISCRIMINATOR[..], new_authority.as_ref()].concat()
}
