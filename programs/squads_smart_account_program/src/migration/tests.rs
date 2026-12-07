//! Unit tests of the migration helpers: the successor address, the source decoders against mainnet
//! accounts, the mirrored governance and its check, the account readers and the event encoding.

use std::str::FromStr;

use anchor_lang::prelude::*;
use anchor_spl::token::spl_token;
use solana_program::program_option::COption;
use solana_program::program_pack::Pack;

use super::accounts::{program_data_authority, stake_meta, vote_withdrawer, StakeMeta};
use super::token::*;
use super::v3::*;
use super::*;
use crate::errors::SmartAccountError;
use crate::events::*;
use crate::state::{Permission, Permissions, Settings, SmartAccountSigner};

const V3_ACCOUNTS: &str = include_str!("fixtures/v3_accounts.txt");
const V4_MULTISIGS: &str = include_str!("fixtures/v4_multisigs.txt");

fn key(byte: u8) -> Pubkey {
    Pubkey::new_from_array([byte; 32])
}

fn hex_decode(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("valid hex"))
        .collect()
}

/// `(label, address, bytes)` for each fixture line that is not a comment.
fn fixtures(text: &'static str) -> Vec<(&'static str, Pubkey, Vec<u8>)> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| {
            let mut parts = line.split_whitespace();
            let label = parts.next().expect("label");
            let address = Pubkey::from_str(parts.next().expect("address")).expect("address");
            (label, address, hex_decode(parts.next().expect("hex")))
        })
        .collect()
}

/// The error code of a failed result; `None` for a success.
fn code<T>(result: Result<T>) -> Option<u32> {
    match result {
        Ok(_) => None,
        Err(Error::AnchorError(error)) => Some(error.error_code_number),
        Err(Error::ProgramError(error)) => panic!("program error {error:?}"),
    }
}

fn error_code(error: SmartAccountError) -> Option<u32> {
    Some(error.into())
}

/// A v4 mainnet multisig with more than one member.
fn v4_multisig() -> (Pubkey, V4Multisig) {
    fixtures(V4_MULTISIGS)
        .into_iter()
        .map(|(_, address, data)| {
            let multisig = decode_v4_multisig(&LEGACY_V4_PROGRAM_ID, &data).expect("decodes");
            (address, multisig)
        })
        .find(|(_, multisig)| multisig.members.len() > 1)
        .expect("multisig fixture")
}

/// v4 `Multisig` account data with `headroom` spare bytes, as on chain.
fn v4_data(multisig: &V4Multisig, headroom: usize) -> Vec<u8> {
    [
        V4_MULTISIG_DISCRIMINATOR.as_slice(),
        &multisig.try_to_vec().expect("encode"),
        &vec![0; headroom],
    ]
    .concat()
}

/// `Ms` account data with these keys and threshold, and `headroom` spare bytes.
fn ms_data(threshold: u16, keys: &[Pubkey], headroom: usize) -> Vec<u8> {
    let count = u32::try_from(keys.len()).expect("count");
    [
        MS_DISCRIMINATOR.as_slice(),
        &threshold.to_le_bytes(),
        &[0; 44],
        &count.to_le_bytes(),
        &keys.iter().flat_map(|key| key.to_bytes()).collect::<Vec<_>>(),
        &vec![0; headroom],
    ]
    .concat()
}

/// The successor settings that the create instructions write for `mirror`.
fn successor_settings(mirror: &MirroredSettings) -> Settings {
    Settings {
        seed: SUCCESSOR_SEED_FLAG,
        settings_authority: mirror.settings_authority,
        threshold: mirror.threshold,
        time_lock: mirror.time_lock,
        transaction_index: 0,
        stale_transaction_index: 0,
        archival_authority: Some(Pubkey::default()),
        archivable_after: 0,
        bump: 255,
        signers: mirror.signers.clone(),
        account_utilization: 0,
        policy_seed: Some(0),
        _reserved2: 0,
    }
}

fn check_settings(mirror: &MirroredSettings, settings: &Settings) -> Option<u32> {
    code(check_mirrored(
        mirror,
        &settings.signers,
        settings.threshold,
        settings.time_lock,
        &settings.settings_authority,
    ))
}

// Successor address.

#[test]
fn successor_seed_has_the_top_bit_and_depends_on_the_lineage_and_the_source() {
    // Arrange
    let source = key(1);

    // Act
    let v4 = successor_settings_seed(&LEGACY_V4_PROGRAM_ID, &source);
    let v3 = successor_settings_seed(&LEGACY_V3_PROGRAM_ID, &source);
    let other = successor_settings_seed(&LEGACY_V4_PROGRAM_ID, &key(2));

    // Assert
    assert!([v4, v3, other]
        .iter()
        .all(|seed| seed & SUCCESSOR_SEED_FLAG != 0));
    assert_eq!(v4, successor_settings_seed(&LEGACY_V4_PROGRAM_ID, &source));
    assert_ne!(v4, v3);
    assert_ne!(v4, other);
}

#[test]
fn successor_seed_is_the_tagged_hash_of_the_lineage() {
    // Arrange
    let source = key(3);
    let hash = solana_program::hash::hashv(&[
        SUCCESSOR_SEED_TAG,
        LEGACY_V4_PROGRAM_ID.as_ref(),
        source.as_ref(),
    ]);
    let low = u128::from_le_bytes(hash.to_bytes()[..16].try_into().expect("16 bytes"));

    // Act
    let seed = successor_settings_seed(&LEGACY_V4_PROGRAM_ID, &source);

    // Assert
    assert_eq!(seed, low | SUCCESSOR_SEED_FLAG);
}

#[test]
fn successor_pda_is_the_settings_pda_of_the_successor_seed() {
    // Arrange
    let (source, _) = v4_multisig();
    let seed = successor_settings_seed(&LEGACY_V4_PROGRAM_ID, &source);

    // Act
    let successor = get_successor_settings_pda(&LEGACY_V4_PROGRAM_ID, &source);

    // Assert
    let expected = Pubkey::find_program_address(
        &[b"smart_account", b"settings", &seed.to_le_bytes()],
        &crate::ID,
    );
    assert_eq!(successor, expected);
}

// v4 source.

#[test]
fn mainnet_v4_multisigs_decode_and_keep_their_members_sorted() {
    // Arrange
    let accounts = fixtures(V4_MULTISIGS);

    // Act
    let decoded: Vec<_> = accounts
        .iter()
        .map(|(_, _, data)| decode_v4_multisig(&LEGACY_V4_PROGRAM_ID, data))
        .collect();

    // Assert
    assert!(!decoded.is_empty());
    assert!(decoded.iter().all(|multisig| multisig.as_ref().map_or(
        false,
        |multisig| multisig.members.windows(2).all(|pair| pair[0].key < pair[1].key)
    )));
    accounts
        .iter()
        .zip(&decoded)
        .for_each(|((_, address, _), multisig)| {
            let multisig = multisig.as_ref().expect("decodes");
            assert_eq!(get_v4_multisig_pda(&multisig.create_key).0, *address);
        });
}

#[test]
fn v4_decoder_ignores_headroom_and_refuses_other_data() {
    // Arrange
    let (_, multisig) = v4_multisig();
    let exact = v4_data(&multisig, 0);
    let headroom = v4_data(&multisig, 320);
    let mut other_discriminator = exact.clone();
    other_discriminator[0] ^= 1;

    // Act + Assert
    assert_eq!(
        decode_v4_multisig(&LEGACY_V4_PROGRAM_ID, &exact),
        Some(multisig.clone())
    );
    assert_eq!(
        decode_v4_multisig(&LEGACY_V4_PROGRAM_ID, &headroom),
        Some(multisig)
    );
    assert_eq!(decode_v4_multisig(&key(9), &exact), None);
    assert_eq!(
        decode_v4_multisig(&LEGACY_V4_PROGRAM_ID, &other_discriminator),
        None
    );
    assert_eq!(
        decode_v4_multisig(&LEGACY_V4_PROGRAM_ID, &exact[..exact.len() - 1]),
        None
    );
}

#[test]
fn v4_mirror_copies_the_governance_and_maps_a_hinted_config_authority() {
    // Arrange
    let (source_key, fixture) = v4_multisig();
    let successor = get_successor_settings_pda(&LEGACY_V4_PROGRAM_ID, &source_key).0;
    let source = V4Multisig {
        config_authority: get_v4_vault_pda(&source_key, 2).0,
        ..fixture
    };

    // Act
    let mapped = mirror_v4(&source, &source_key, &successor, Some(2)).expect("mirror");
    let unmapped = mirror_v4(&source, &source_key, &successor, None).expect("mirror");
    let wrong_hint = mirror_v4(&source, &source_key, &successor, Some(1));

    // Assert
    assert_eq!(
        mapped.settings_authority,
        get_smart_account_pda(&successor, 2).0
    );
    assert_eq!(mapped.signers, source.members);
    assert_eq!(mapped.threshold, source.threshold);
    assert_eq!(mapped.time_lock, source.time_lock);
    assert_eq!(unmapped.settings_authority, source.config_authority);
    assert_eq!(
        code(wrong_hint),
        error_code(SmartAccountError::MigrationInvalidVaultHint)
    );
}

#[test]
fn v4_mirrored_settings_pass_the_check_and_every_drift_fails_it() {
    // Arrange
    let (source_key, source) = v4_multisig();
    let successor = get_successor_settings_pda(&LEGACY_V4_PROGRAM_ID, &source_key).0;
    let mirror = mirror_v4(&source, &source_key, &successor, None).expect("mirror");
    let settings = successor_settings(&mirror);
    let drift = |change: fn(&mut Settings)| {
        let mut drifted = settings.clone();
        change(&mut drifted);
        check_settings(&mirror, &drifted)
    };
    let drifts: [fn(&mut Settings); 6] = [
        |s| {
            s.signers.push(SmartAccountSigner {
                key: Pubkey::new_from_array([255; 32]),
                permissions: Permissions::all(),
            })
        },
        |s| s.signers.truncate(s.signers.len() - 1),
        |s| s.signers[0].permissions.mask ^= Permission::Initiate as u8,
        |s| s.threshold += 1,
        |s| s.time_lock += 1,
        |s| s.settings_authority = Pubkey::new_from_array([7; 32]),
    ];

    // Act
    let mirrored = check_settings(&mirror, &settings);
    let drifted: Vec<_> = drifts.into_iter().map(drift).collect();
    let indexes_moved = drift(|s| {
        s.transaction_index = 9;
        s.stale_transaction_index = 9;
    });

    // Assert
    assert_eq!(mirrored, None);
    assert!(drifted
        .iter()
        .all(|result| *result == error_code(SmartAccountError::MigrationGovernanceMismatch)));
    assert_eq!(indexes_moved, None, "the transaction indexes are not governance");
}

#[test]
fn v4_config_authority_vault_needs_the_same_hint_at_every_call() {
    // Arrange
    let (source_key, fixture) = v4_multisig();
    let successor = get_successor_settings_pda(&LEGACY_V4_PROGRAM_ID, &source_key).0;
    let source = V4Multisig {
        config_authority: get_v4_vault_pda(&source_key, 1).0,
        ..fixture
    };
    let created = successor_settings(
        &mirror_v4(&source, &source_key, &successor, Some(1)).expect("mirror"),
    );
    let check = |hint| {
        mirror_v4(&source, &source_key, &successor, hint)
            .and_then(|mirror| {
                check_mirrored(
                    &mirror,
                    &created.signers,
                    created.threshold,
                    created.time_lock,
                    &created.settings_authority,
                )
            })
    };

    // Act
    let with_hint = check(Some(1));
    let without_hint = check(None);

    // Assert
    assert_eq!(code(with_hint), None);
    assert_eq!(
        code(without_hint),
        error_code(SmartAccountError::MigrationGovernanceMismatch)
    );
}

#[test]
fn v4_mainnet_mirrors_pass_the_settings_invariant() {
    // Arrange
    let accounts = fixtures(V4_MULTISIGS);

    // Act
    let results: Vec<_> = accounts
        .iter()
        .map(|(_, address, data)| {
            let source = decode_v4_multisig(&LEGACY_V4_PROGRAM_ID, data).expect("decodes");
            let successor = get_successor_settings_pda(&LEGACY_V4_PROGRAM_ID, address).0;
            let mirror = mirror_v4(&source, address, &successor, None).expect("mirror");
            code(successor_settings(&mirror).invariant())
        })
        .collect();

    // Assert
    assert!(results.iter().all(Option::is_none), "{results:?}");
}

// v3 source.

#[test]
fn mainnet_v3_multisigs_decode_and_match_their_pda() {
    // Arrange
    let accounts = fixtures(V3_ACCOUNTS);

    // Act
    let decoded: Vec<_> = accounts
        .iter()
        .map(|(_, _, data)| decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, data).expect("decodes"))
        .collect();

    // Assert: the address is the PDA of the stored create key (bytes 21..53) and bump (byte 20).
    let shape: Vec<_> = decoded
        .iter()
        .map(|ms| (ms.threshold, ms.keys.len()))
        .collect();
    assert_eq!(shape, [(3, 6), (2, 2)]);
    assert!(decoded
        .iter()
        .all(|ms| ms.keys.windows(2).all(|pair| pair[0] < pair[1])));
    accounts.iter().for_each(|(_, address, data)| {
        let create_key = Pubkey::try_from(&data[21..53]).expect("create key");
        assert_eq!(get_v3_multisig_pda(&create_key), (*address, data[20]));
    });
}

#[test]
fn v3_authority_pda_matches_a_mainnet_signer() {
    // Arrange: authority 1 of EXkcJ... signs in mainnet transactions.
    let (_, multisig, _) = fixtures(V3_ACCOUNTS)[0].clone();
    let signer = Pubkey::from_str("MmHsqX4LxTfifxoH8BVRLUKrwDn1LPCac6YcCZTHhwt").expect("address");

    // Act
    let (authority, _) = get_v3_authority_pda(&multisig, 1);

    // Assert
    assert_eq!(authority, signer);
}

#[test]
fn v3_decoder_ignores_headroom_and_refuses_other_data() {
    // Arrange
    let keys = [key(1), key(2), key(3)];
    let expected = V3Multisig {
        threshold: 2,
        keys: keys.to_vec(),
    };
    let exact = ms_data(2, &keys, 0);
    let headroom = ms_data(2, &keys, 320);
    let mut other_discriminator = exact.clone();
    other_discriminator[0] ^= 1;
    let mut huge_count = exact.clone();
    huge_count[54..58].copy_from_slice(&u32::MAX.to_le_bytes());

    // Act + Assert
    assert_eq!(
        decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, &exact),
        Some(expected.clone())
    );
    assert_eq!(
        decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, &headroom),
        Some(expected)
    );
    assert_eq!(v3_member_count(&headroom), Some(3));
    assert_eq!(decode_v3_multisig(&key(9), &exact), None);
    assert_eq!(
        decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, &other_discriminator),
        None
    );
    assert_eq!(
        decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, &exact[..exact.len() - 1]),
        None
    );
    assert_eq!(decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, &huge_count), None);
    assert_eq!(decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, &exact[..40]), None);
}

#[test]
fn v3_authority_n_maps_to_account_n_minus_1_from_1_to_256_only() {
    // Arrange
    let indexes = [0, 1, 2, 256, 257, u32::MAX];
    let invalid = error_code(SmartAccountError::MigrationInvalidAuthorityIndex);

    // Act
    let mapped = indexes.map(|index| v3_account_index(index).map_err(|error| code::<()>(Err(error))));
    let seeds = [1, 2, 256].map(v3_account_seed);

    // Assert
    assert_eq!(
        mapped,
        [Err(invalid), Ok(0), Ok(1), Ok(255), Err(invalid), Err(invalid)]
    );
    assert_eq!(seeds, [[0], [1], [255]]);
}

#[test]
fn v3_mirror_gives_every_member_every_permission_and_nothing_else() {
    // Arrange: unsorted keys, so the mirror must sort them.
    let source = V3Multisig {
        threshold: 2,
        keys: vec![key(3), key(1), key(2)],
    };

    // Act
    let mirror = mirror_v3(&source);

    // Assert
    let all = Permissions::from_vec(&[Permission::Initiate, Permission::Vote, Permission::Execute]);
    let signers: Vec<_> = [1, 2, 3]
        .map(|byte| SmartAccountSigner {
            key: key(byte),
            permissions: all,
        })
        .to_vec();
    assert_eq!(mirror.signers, signers);
    assert_eq!(mirror.threshold, 2);
    assert_eq!(mirror.time_lock, 0);
    assert_eq!(mirror.settings_authority, Pubkey::default());
}

#[test]
fn v3_mirrored_settings_pass_the_check_and_member_drift_fails_it() {
    // Arrange
    let source = decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, &fixtures(V3_ACCOUNTS)[0].2)
        .expect("decodes");
    let settings = successor_settings(&mirror_v3(&source));
    let changed = V3Multisig {
        keys: [source.keys.clone(), vec![Pubkey::new_from_array([255; 32])]].concat(),
        ..source.clone()
    };

    // Act
    let mirrored = check_settings(&mirror_v3(&source), &settings);
    let drifted = check_settings(&mirror_v3(&changed), &settings);
    let invariant = code(settings.invariant());

    // Assert
    assert_eq!(mirrored, None);
    assert_eq!(
        drifted,
        error_code(SmartAccountError::MigrationGovernanceMismatch)
    );
    assert_eq!(invariant, None);
}

// Item accounts.

#[test]
fn migrate_item_count_accepts_whole_items_up_to_the_limit() {
    // Arrange
    let cases = [
        (0, 0),
        (1, 0),
        (6, 3),
        (7, 3),
        (MAX_MIGRATE_ITEMS, 1),
        (MAX_MIGRATE_ITEMS + 1, 1),
        (3 * MAX_MIGRATE_ITEMS, 3),
    ];

    // Act
    let counts = cases.map(|(accounts, per_item)| {
        migrate_item_count(accounts, per_item).map_err(|error| code::<()>(Err(error)))
    });

    // Assert
    let partial = error_code(SmartAccountError::MigrationInvalidAssetAccounts);
    let too_many = error_code(SmartAccountError::InvalidInstructionArgs);
    assert_eq!(
        counts,
        [
            Ok(0),
            Err(partial),
            Ok(2),
            Err(partial),
            Ok(MAX_MIGRATE_ITEMS),
            Err(too_many),
            Ok(MAX_MIGRATE_ITEMS),
        ]
    );
}

#[test]
fn associated_token_address_matches_the_known_derivation() {
    // Arrange
    let (owner, mint) = (key(1), key(2));

    // Act
    let address = get_associated_token_address(&owner, &mint, &TOKEN_PROGRAM_ID);

    // Assert
    let expected = Pubkey::find_program_address(
        &[owner.as_ref(), TOKEN_PROGRAM_ID.as_ref(), mint.as_ref()],
        &ASSOCIATED_TOKEN_PROGRAM_ID,
    )
    .0;
    assert_eq!(address, expected);
    assert_ne!(
        address,
        get_associated_token_address(&owner, &mint, &TOKEN_2022_PROGRAM_ID)
    );
}

// Native account readers.

/// A small deterministic byte source: every reader must accept any bytes without a panic.
fn noise(seed: u64, len: usize) -> Vec<u8> {
    (0..len)
        .scan(seed, |state, _| {
            *state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            Some((*state >> 56) as u8)
        })
        .collect()
}

#[test]
fn readers_accept_any_bytes() {
    // Arrange
    let inputs: Vec<Vec<u8>> = (0..400u64)
        .map(|seed| {
            let mut data = noise(seed, (seed as usize * 7) % 420);
            // Valid tags reach the deeper parsing paths.
            if let Some(first) = data.first_mut() {
                *first = (seed % 4) as u8;
            }
            data
        })
        .collect();

    // Act + Assert: no panic.
    inputs.iter().for_each(|data| {
        let _ = stake_meta(data);
        let _ = vote_withdrawer(data);
        let _ = program_data_authority(data);
        let _ = read_token_account(data);
        let _ = read_mint(data).map(|mint| {
            let _ = mint.state();
            let _ = mint.authority(TokenAuthorityKind::MetadataUpdate);
        });
        let _ = decode_v3_multisig(&LEGACY_V3_PROGRAM_ID, data);
        let _ = decode_v4_multisig(&LEGACY_V4_PROGRAM_ID, data);
    });
}

#[test]
fn stake_meta_reads_initialized_and_delegated_accounts_only() {
    // Arrange: tag, rent reserve, staker, withdrawer, lockup (timestamp, epoch, custodian).
    let meta = |tag: u32| {
        [
            tag.to_le_bytes().as_slice(),
            &5u64.to_le_bytes(),
            key(1).as_ref(),
            key(2).as_ref(),
            &(-7i64).to_le_bytes(),
            &9u64.to_le_bytes(),
            key(3).as_ref(),
            &[0; 76],
        ]
        .concat()
    };

    // Act
    let read = [0u32, 1, 2, 3].map(|tag| stake_meta(&meta(tag)));

    // Assert
    let expected = StakeMeta {
        staker: key(1),
        withdrawer: key(2),
        lockup_unix_timestamp: -7,
        lockup_epoch: 9,
        custodian: key(3),
    };
    assert_eq!(read, [None, Some(expected), Some(expected), None]);
    assert_eq!(stake_meta(&meta(1)[..123]), None);
}

#[test]
fn vote_withdrawer_reads_the_current_vote_state_versions() {
    // Arrange: tag, node pubkey, authorized withdrawer.
    let vote = |tag: u32| [tag.to_le_bytes().as_slice(), key(1).as_ref(), key(2).as_ref()].concat();

    // Act
    let read = [0u32, 1, 2, 3, 4].map(|tag| vote_withdrawer(&vote(tag)));

    // Assert
    assert_eq!(read, [None, Some(key(2)), Some(key(2)), Some(key(2)), None]);
    assert_eq!(vote_withdrawer(&vote(2)[..67]), None);
}

#[test]
fn program_data_authority_reads_only_program_data() {
    // Arrange: tag, slot, option tag, authority.
    let program_data = |tag: u32, option: u8| {
        [
            tag.to_le_bytes().as_slice(),
            &42u64.to_le_bytes(),
            &[option],
            key(4).as_ref(),
        ]
        .concat()
    };

    // Act
    let read = [(3, 1), (3, 0), (3, 2), (2, 1)]
        .map(|(tag, option)| program_data_authority(&program_data(tag, option)));

    // Assert
    assert_eq!(read, [Some(Some(key(4))), Some(None), None, None]);
}

// Token readers.

/// A Token-2022 TLV entry.
fn tlv(extension: u16, value: &[u8]) -> Vec<u8> {
    let length = u16::try_from(value.len()).expect("length");
    [&extension.to_le_bytes()[..], &length.to_le_bytes(), value].concat()
}

/// A token account base (165 bytes): Token's layout, which Token-2022 shares.
fn token_account_base(owner: Pubkey, amount: u64, state: u8, close: Option<Pubkey>) -> Vec<u8> {
    let mut data = vec![0; 165];
    let account = spl_token::state::Account {
        mint: key(10),
        owner,
        amount,
        delegate: COption::None,
        state: match state {
            2 => spl_token::state::AccountState::Frozen,
            _ => spl_token::state::AccountState::Initialized,
        },
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: close.map_or(COption::None, COption::Some),
    };
    spl_token::state::Account::pack(account, &mut data).expect("pack");
    data
}

/// A Token-2022 account: the base, the account type and the extensions.
fn token_2022_account(base: &[u8], extensions: &[Vec<u8>]) -> Vec<u8> {
    [base, &[2], &extensions.concat()].concat()
}

/// A mint base (82 bytes) with these authorities.
fn mint_base(mint_authority: Option<Pubkey>, freeze_authority: Option<Pubkey>) -> Vec<u8> {
    let mut data = vec![0; 82];
    let mint = spl_token::state::Mint {
        mint_authority: mint_authority.map_or(COption::None, COption::Some),
        supply: 1_000,
        decimals: 6,
        is_initialized: true,
        freeze_authority: freeze_authority.map_or(COption::None, COption::Some),
    };
    spl_token::state::Mint::pack(mint, &mut data).expect("pack");
    data
}

/// A Token-2022 mint: the base, zero padding to 165 bytes, the account type and the extensions.
fn token_2022_mint(base: &[u8], extensions: &[Vec<u8>]) -> Vec<u8> {
    [base, &[0; 83], &[1], &extensions.concat()].concat()
}

#[test]
fn token_account_reader_reads_the_token_layout() {
    // Arrange
    let legacy = token_account_base(key(1), 500, 1, Some(key(5)));
    let frozen = token_account_base(key(1), 0, 2, None);

    // Act
    let read = read_token_account(&legacy).expect("token account");
    let read_frozen = read_token_account(&frozen).expect("token account");

    // Assert
    assert_eq!(
        read,
        TokenAccountState {
            mint: key(10),
            owner: key(1),
            amount: 500,
            frozen: false,
            close_authority: Some(key(5)),
            withheld: 0,
            cpi_guard: false,
            immutable_owner: false,
            confidential_closable: true,
        }
    );
    assert!(read_frozen.frozen);
    assert_eq!(read_token_account(&[0; 165]), None, "uninitialized");
    assert_eq!(read_token_account(&legacy[..164]), None);
}

#[test]
fn token_account_reader_reads_the_token_2022_extensions() {
    // Arrange
    let base = token_account_base(key(1), 7, 1, None);
    let fees = tlv(2, &11u64.to_le_bytes());
    let guard = tlv(11, &[1]);
    let immutable = tlv(7, &[]);
    let data = token_2022_account(&base, &[immutable, fees, guard]);

    // Act
    let read = read_token_account(&data).expect("token account");

    // Assert
    assert_eq!(read.withheld, 11);
    assert!(read.cpi_guard);
    assert!(read.immutable_owner);
    assert_eq!(read.amount, 7);
}

#[test]
fn token_account_reader_closes_only_empty_confidential_balances() {
    // Arrange: the confidential account extension (295 bytes) and fee amount (64 bytes).
    let base = token_account_base(key(1), 0, 1, None);
    let confidential = |pending: u8| {
        let mut value = vec![0; 295];
        value[0] = 1;
        value[40] = pending;
        tlv(5, &value)
    };
    let fee = |withheld: u8| tlv(17, &[vec![withheld], vec![0; 63]].concat());
    let cases = [
        (vec![confidential(0)], true),
        (vec![confidential(1)], false),
        (vec![confidential(0), fee(0)], true),
        (vec![confidential(0), fee(1)], false),
    ];

    // Act
    let read: Vec<_> = cases
        .iter()
        .map(|(extensions, _)| {
            read_token_account(&token_2022_account(&base, extensions))
                .expect("token account")
                .confidential_closable
        })
        .collect();

    // Assert
    let expected: Vec<_> = cases.iter().map(|(_, closable)| *closable).collect();
    assert_eq!(read, expected);
}

#[test]
fn token_readers_refuse_other_account_types_and_bad_padding() {
    // Arrange
    let account = token_account_base(key(1), 7, 1, None);
    let mint = mint_base(Some(key(1)), None);
    let account_as_mint = [account.as_slice(), &[1]].concat();
    let mut padded_mint = token_2022_mint(&mint, &[]);
    padded_mint[100] = 1;

    // Act + Assert
    assert_eq!(read_token_account(&account_as_mint), None);
    assert!(read_mint(&token_2022_mint(&mint, &[])).is_some());
    assert!(read_mint(&padded_mint).is_none());
    assert!(read_mint(&account).is_none());
    assert!(read_mint(&[0; 355]).is_none(), "the SPL multisig size");
}

#[test]
fn mint_reader_finds_every_authority() {
    // Arrange: one extension for each authority, each with a distinct key.
    let keyed = |byte: u8, extra: usize| [key(byte).as_ref(), &vec![0; extra]].concat();
    let extensions = vec![
        tlv(1, &[key(21).as_ref(), key(22).as_ref(), &[0; 44]].concat()),
        tlv(3, &keyed(23, 0)),
        tlv(10, &keyed(24, 20)),
        tlv(12, &keyed(25, 0)),
        tlv(4, &keyed(26, 33)),
        tlv(14, &keyed(27, 32)),
        tlv(16, &keyed(28, 40)),
        tlv(18, &keyed(29, 32)),
        tlv(20, &keyed(30, 32)),
        tlv(22, &keyed(31, 32)),
        tlv(25, &keyed(32, 24)),
        tlv(26, &keyed(33, 1)),
        tlv(28, &keyed(34, 0)),
        tlv(19, &keyed(35, 60)),
    ];
    let data = token_2022_mint(&mint_base(Some(key(19)), Some(key(20))), &extensions);
    let mint = read_mint(&data).expect("mint");
    let kinds = [
        (TokenAuthorityKind::MintTokens, 19),
        (TokenAuthorityKind::FreezeAccount, 20),
        (TokenAuthorityKind::TransferFeeConfig, 21),
        (TokenAuthorityKind::WithheldWithdraw, 22),
        (TokenAuthorityKind::CloseMint, 23),
        (TokenAuthorityKind::InterestRate, 24),
        (TokenAuthorityKind::PermanentDelegate, 25),
        (TokenAuthorityKind::ConfidentialTransferMint, 26),
        (TokenAuthorityKind::TransferHookProgramId, 27),
        (TokenAuthorityKind::ConfidentialTransferFeeConfig, 28),
        (TokenAuthorityKind::MetadataPointer, 29),
        (TokenAuthorityKind::GroupPointer, 30),
        (TokenAuthorityKind::GroupMemberPointer, 31),
        (TokenAuthorityKind::ScaledUiAmount, 32),
        (TokenAuthorityKind::Pause, 33),
        (TokenAuthorityKind::PermissionedBurn, 34),
        (TokenAuthorityKind::MetadataUpdate, 35),
    ];

    // Act
    let read: Vec<_> = kinds.iter().map(|(kind, _)| mint.authority(*kind)).collect();

    // Assert
    let expected: Vec<_> = kinds.iter().map(|(_, byte)| Some(Some(key(*byte)))).collect();
    assert_eq!(read, expected);
    assert_eq!(mint.authority(TokenAuthorityKind::AccountOwner), None);
    assert_eq!(mint.authority(TokenAuthorityKind::CloseAccount), None);
}

#[test]
fn mint_reader_reads_missing_and_unset_authorities() {
    // Arrange
    let plain = mint_base(None, None);
    let unset_close = token_2022_mint(&mint_base(None, None), &[tlv(3, &[0; 32])]);

    // Act
    let plain = read_mint(&plain).expect("mint");
    let unset_close = read_mint(&unset_close).expect("mint");

    // Assert
    assert_eq!(plain.authority(TokenAuthorityKind::MintTokens), Some(None));
    assert_eq!(plain.authority(TokenAuthorityKind::CloseMint), None);
    assert_eq!(unset_close.authority(TokenAuthorityKind::CloseMint), Some(None));
}

#[test]
fn mint_state_flags_transfers_that_a_cpi_cannot_make() {
    // Arrange
    let base = mint_base(Some(key(1)), None);
    let hook = |program: u8| tlv(14, &[key(1).as_ref(), &[program; 32]].concat());
    let cases = [
        (vec![], false, false),
        (vec![hook(0)], false, false),
        (vec![hook(9)], true, false),
        (vec![tlv(9, &[])], true, false),
        (vec![tlv(26, &[key(1).as_ref(), &[0][..]].concat())], false, false),
        (vec![tlv(26, &[key(1).as_ref(), &[1][..]].concat())], true, false),
        (vec![tlv(6, &[2])], false, true),
        (vec![tlv(6, &[1])], false, false),
    ];

    // Act
    let read: Vec<_> = cases
        .iter()
        .map(|(extensions, _, _)| {
            let state = read_mint(&token_2022_mint(&base, extensions)).expect("mint").state();
            (state.unsupported, state.default_frozen, state.decimals)
        })
        .collect();

    // Assert
    let expected: Vec<_> = cases
        .iter()
        .map(|(_, unsupported, frozen)| (*unsupported, *frozen, 6))
        .collect();
    assert_eq!(read, expected);
}

// Token instructions.

#[test]
fn token_instruction_data_matches_the_token_program_encoding() {
    // Arrange
    let new_authority = key(8);

    // Act
    let transfer = transfer_checked_data(1_000, 6);
    let close = close_account_data();
    let set = set_authority_data(2, &new_authority);
    let metadata = metadata_update_authority_data(&new_authority);

    // Assert
    let expected_transfer = spl_token::instruction::transfer_checked(
        &TOKEN_PROGRAM_ID,
        &key(1),
        &key(2),
        &key(3),
        &key(4),
        &[],
        1_000,
        6,
    )
    .expect("instruction")
    .data;
    let expected_set = spl_token::instruction::set_authority(
        &TOKEN_PROGRAM_ID,
        &key(1),
        Some(&new_authority),
        spl_token::instruction::AuthorityType::AccountOwner,
        &key(4),
        &[],
    )
    .expect("instruction")
    .data;
    let discriminator =
        solana_program::hash::hash(b"spl_token_metadata_interface:update_the_authority");
    assert_eq!(transfer, expected_transfer);
    assert_eq!(close, vec![9]);
    assert_eq!(set, expected_set);
    assert_eq!(metadata[..8], discriminator.to_bytes()[..8]);
    assert_eq!(metadata[8..], new_authority.to_bytes());
}

#[test]
fn token_authority_kinds_follow_the_token_2022_authority_type_order() {
    // Arrange
    let kinds = [
        TokenAuthorityKind::MintTokens,
        TokenAuthorityKind::FreezeAccount,
        TokenAuthorityKind::AccountOwner,
        TokenAuthorityKind::CloseAccount,
        TokenAuthorityKind::TransferFeeConfig,
        TokenAuthorityKind::WithheldWithdraw,
        TokenAuthorityKind::CloseMint,
        TokenAuthorityKind::InterestRate,
        TokenAuthorityKind::PermanentDelegate,
        TokenAuthorityKind::ConfidentialTransferMint,
        TokenAuthorityKind::TransferHookProgramId,
        TokenAuthorityKind::ConfidentialTransferFeeConfig,
        TokenAuthorityKind::MetadataPointer,
        TokenAuthorityKind::GroupPointer,
        TokenAuthorityKind::GroupMemberPointer,
        TokenAuthorityKind::ScaledUiAmount,
        TokenAuthorityKind::Pause,
        TokenAuthorityKind::PermissionedBurn,
        TokenAuthorityKind::MetadataUpdate,
    ];

    // Act
    let types: Vec<_> = kinds.iter().map(|kind| kind.authority_type()).collect();

    // Assert
    let expected: Vec<_> = (0..18u8).map(Some).chain([None]).collect();
    assert_eq!(types, expected);
}

// Events.

#[test]
fn migration_events_round_trip_through_borsh() {
    // Arrange
    let events = [
        SmartAccountEvent::MigrationEvent(MigrationEvent {
            scope: MigrationScope::TokenAuthorities,
            settings_pubkey: key(1),
            source_multisig: key(2),
            source: MigrationSourceVault::V3 { authority_index: 256 },
            account_index: 255,
            source_vault: key(3),
            smart_account: key(4),
            outcomes: vec![
                MigrationOutcome {
                    kind: MigrationAssetKind::TokenAuthority(TokenAuthorityKind::Pause),
                    account: key(5),
                    result: MigrationResult::Moved {
                        amount: 0,
                        closed: false,
                    },
                },
                MigrationOutcome {
                    kind: MigrationAssetKind::StakeWithdrawer,
                    account: key(6),
                    result: MigrationResult::Skipped(MigrationSkipReason::Locked),
                },
            ],
            memo: Some("memo".to_string()),
        }),
        SmartAccountEvent::CreateSmartAccountFromEvent(CreateSmartAccountFromEvent {
            settings_pubkey: key(1),
            source_multisig: key(2),
            source: MigrationSourceVault::V4 { vault_index: 3 },
            source_vault: key(3),
            creation_fee: 10,
            memo: None,
        }),
    ];

    // Act
    let decoded: Vec<_> = events
        .iter()
        .map(|event| {
            let bytes = event.try_to_vec().expect("encode");
            SmartAccountEvent::try_from_slice(&bytes)
                .expect("decode")
                .try_to_vec()
                .expect("encode")
                == bytes
        })
        .collect();

    // Assert
    assert_eq!(decoded, [true, true]);
}

#[test]
fn a_full_migration_event_fits_in_one_log_event_cpi() {
    // Arrange: 64 stake accounts give 192 outcomes, the largest event; plus a long memo.
    let outcome = MigrationOutcome {
        kind: MigrationAssetKind::StakeCustodian,
        account: key(1),
        result: MigrationResult::Moved {
            amount: u64::MAX,
            closed: true,
        },
    };
    let event = SmartAccountEvent::MigrationEvent(MigrationEvent {
        scope: MigrationScope::Stakes,
        settings_pubkey: key(1),
        source_multisig: key(2),
        source: MigrationSourceVault::V4 { vault_index: 0 },
        account_index: 0,
        source_vault: key(3),
        smart_account: key(4),
        outcomes: vec![outcome; 3 * MAX_MIGRATE_ITEMS],
        memo: Some("m".repeat(256)),
    });

    // Act
    let size = event.try_to_vec().expect("encode").len();

    // Assert: the CPI instruction data limit is 10 KiB.
    assert!(size + 12 < 10 * 1024, "{size}");
}
