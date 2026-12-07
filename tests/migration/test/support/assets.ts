// Plants the assets that a source vault holds: Token and Token-2022 mints and accounts (with TLV
// extensions), stake accounts, vote accounts and loader-v3 ProgramData accounts.
import { type Address, type KeyPairSigner, generateKeyPairSigner, getProgramDerivedAddress } from '@solana/kit';

import { addressAt, concat, i64, pubkey, readU64, u16, u32, u64, u8 } from './bytes.ts';
import {
  type Svm,
  ATA_PROGRAM,
  CLOCK_SYSVAR,
  LOADER_V3,
  RENT_SYSVAR,
  STAKE_PROGRAM,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  VOTE_PROGRAM,
  accountData,
  readonly,
  sendOk,
  setRaw,
  signer,
  writable,
} from './svm.ts';

const ZERO = new Uint8Array(32);
const coption = (key: Address | null) => (key ? concat(u32(1), pubkey(key)) : concat(u32(0), ZERO));
const optionalKey = (key: Address | null) => (key ? pubkey(key) : ZERO);

export const ataPda = async (owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM) =>
  (
    await getProgramDerivedAddress({
      programAddress: ATA_PROGRAM,
      seeds: [pubkey(owner), pubkey(tokenProgram), pubkey(mint)],
    })
  )[0];

/** One Token-2022 TLV entry: type, length, value. */
export const tlv = (type: number, value: Uint8Array) => concat(u16(type), u16(value.length), value);

/** Base state, zero padding to 165 bytes, the account type, then the TLV entries. */
const withExtensions = (base: Uint8Array, accountType: number, extensions: readonly Uint8Array[]) =>
  extensions.length === 0 ? base : concat(base, new Uint8Array(165 - base.length), u8(accountType), ...extensions);

/** Token-2022 extensions of a mint, each with its authority (all fixed size but metadata). */
export const ext = {
  transferFeeConfig: (feeAuthority: Address | null, withdrawAuthority: Address | null) =>
    tlv(1, concat(optionalKey(feeAuthority), optionalKey(withdrawAuthority), u64(0), new Uint8Array(36))),
  mintCloseAuthority: (authority: Address | null) => tlv(3, optionalKey(authority)),
  defaultAccountStateFrozen: () => tlv(6, u8(2)),
  nonTransferable: () => tlv(9, new Uint8Array()),
  permanentDelegate: (delegate: Address | null) => tlv(12, optionalKey(delegate)),
  transferHook: (authority: Address | null, program: Address | null) => tlv(14, concat(optionalKey(authority), optionalKey(program))),
  metadataPointer: (authority: Address | null, metadata: Address | null) => tlv(18, concat(optionalKey(authority), optionalKey(metadata))),
  tokenMetadata: (updateAuthority: Address | null, mint: Address) =>
    tlv(19, concat(optionalKey(updateAuthority), pubkey(mint), u32(4), new TextEncoder().encode('Name'), u32(1), u8(0x53), u32(0), u32(0))),
  pausable: (authority: Address | null, paused = false) => tlv(26, concat(optionalKey(authority), u8(paused ? 1 : 0))),
} as const;

export type MintInput = {
  readonly tokenProgram?: Address;
  readonly mintAuthority?: Address | null;
  readonly freezeAuthority?: Address | null;
  readonly decimals?: number;
  readonly supply?: bigint;
  /** Token-2022 only. A function gets the mint address (for the metadata extension). */
  readonly extensions?: readonly (Uint8Array | ((mint: Address) => Uint8Array))[];
};

export async function plantMint(env: Svm, input: MintInput = {}): Promise<Address> {
  const mint = (await generateKeyPairSigner()).address;
  const base = concat(
    coption(input.mintAuthority ?? null),
    u64(input.supply ?? 1_000_000_000n),
    u8(input.decimals ?? 6),
    u8(1),
    coption(input.freezeAuthority ?? null),
  );
  const extensions = (input.extensions ?? []).map((entry) => (typeof entry === 'function' ? entry(mint) : entry));
  setRaw(env.svm, mint, input.tokenProgram ?? TOKEN_PROGRAM, withExtensions(base, 1, extensions));
  return mint;
}

export type TokenAccountInput = {
  readonly mint: Address;
  readonly owner: Address;
  readonly amount: bigint;
  readonly tokenProgram?: Address;
  readonly frozen?: boolean;
  /** The associated token account of `owner`, or a random address. */
  readonly associated?: boolean;
  readonly closeAuthority?: Address | null;
  readonly extensions?: readonly Uint8Array[];
};

export async function plantTokenAccount(env: Svm, input: TokenAccountInput): Promise<Address> {
  const tokenProgram = input.tokenProgram ?? TOKEN_PROGRAM;
  const account =
    input.associated === false
      ? (await generateKeyPairSigner()).address
      : await ataPda(input.owner, input.mint, tokenProgram);
  const base = concat(
    pubkey(input.mint),
    pubkey(input.owner),
    u64(input.amount),
    coption(null),
    u8(input.frozen ? 2 : 1),
    concat(u32(0), u64(0)),
    u64(0),
    coption(input.closeAuthority ?? null),
  );
  setRaw(env.svm, account, tokenProgram, withExtensions(base, 2, input.extensions ?? []));
  return account;
}

/** The fields of a token account that the tests read. */
export function readTokenAccount(env: Svm, account: Address) {
  const data = accountData(env.svm, account);
  if (!data) return null;
  return { mint: addressAt(data, 0), owner: addressAt(data, 32), amount: readU64(data, 64) };
}

/** A COption authority of a mint: `MintTokens` (offset 0) or `FreezeAccount` (offset 46). */
export function readMintAuthority(env: Svm, mint: Address, offset: 0 | 46): Address | null {
  const data = accountData(env.svm, mint)!;
  return data[offset] === 1 ? addressAt(data, offset + 4) : null;
}

/** The first 32-byte key of the Token-2022 extension `type` of a mint (or account). */
export function readExtensionKey(env: Svm, account: Address, type: number, offset = 0): Address | null {
  const data = accountData(env.svm, account)!;
  let at = 166;
  while (at + 4 <= data.length) {
    const entryType = data[at]! | (data[at + 1]! << 8);
    const length = data[at + 2]! | (data[at + 3]! << 8);
    if (entryType === type) {
      const key = addressAt(data, at + 4 + offset);
      return pubkey(key).every((byte) => byte === 0) ? null : key;
    }
    if (entryType === 0) return null;
    at += 4 + length;
  }
  return null;
}

export type StakeInput = {
  readonly staker: Address;
  readonly withdrawer: Address;
  readonly custodian?: Address;
  readonly lockupUnixTimestamp?: bigint;
  readonly lockupEpoch?: bigint;
};

/** An `Initialized` stake account (bincode `StakeStateV2::Initialized(Meta)`, 200 bytes). */
export async function plantStake(env: Svm, input: StakeInput): Promise<Address> {
  const stake = (await generateKeyPairSigner()).address;
  const rent = env.svm.minimumBalanceForRentExemption(200n);
  const meta = concat(
    u32(1),
    u64(rent),
    pubkey(input.staker),
    pubkey(input.withdrawer),
    i64(input.lockupUnixTimestamp ?? 0n),
    u64(input.lockupEpoch ?? 0n),
    input.custodian ? pubkey(input.custodian) : ZERO,
  );
  setRaw(env.svm, stake, STAKE_PROGRAM, concat(meta, new Uint8Array(200 - meta.length)));
  return stake;
}

/** The staker, withdrawer and custodian of a stake account. */
export function readStake(env: Svm, stake: Address) {
  const data = accountData(env.svm, stake)!;
  return { staker: addressAt(data, 12), withdrawer: addressAt(data, 44), custodian: addressAt(data, 92) };
}

const VOTE_STATE_SIZE = 3762n;

/** A vote account that the vote program initializes, with `withdrawer` as its withdrawer. */
export async function createVoteAccount(env: Svm, withdrawer: Address): Promise<Address> {
  const vote: KeyPairSigner = await generateKeyPairSigner();
  const node: KeyPairSigner = await generateKeyPairSigner();
  const space = VOTE_STATE_SIZE;
  const rent = env.svm.minimumBalanceForRentExemption(space);
  await sendOk(
    env,
    [
      {
        programAddress: SYSTEM_PROGRAM,
        accounts: [signer(env.payer), signer(vote)],
        data: concat(u32(0), u64(rent), u64(space), pubkey(VOTE_PROGRAM)),
      },
      {
        programAddress: VOTE_PROGRAM,
        accounts: [writable(vote.address), readonly(RENT_SYSVAR), readonly(CLOCK_SYSVAR), signer(node, false)],
        data: concat(u32(0), pubkey(node.address), pubkey(node.address), pubkey(withdrawer), u8(0)),
      },
    ],
    [vote, node],
  );
  return vote.address;
}

/** The authorized withdrawer of a vote account (after the version tag and the node key). */
export const readVoteWithdrawer = (env: Svm, vote: Address) => addressAt(accountData(env.svm, vote)!, 36);

/** A loader-v3 `ProgramData` account with `authority` as its upgrade authority. */
export async function plantProgramData(env: Svm, authority: Address | null): Promise<Address> {
  const programData = (await generateKeyPairSigner()).address;
  const head = concat(u32(3), u64(0), authority ? concat(u8(1), pubkey(authority)) : u8(0), authority ? new Uint8Array() : ZERO);
  setRaw(env.svm, programData, LOADER_V3, concat(head, new Uint8Array(64)));
  return programData;
}

/** The upgrade authority of a `ProgramData` account. */
export function readUpgradeAuthority(env: Svm, programData: Address): Address | null {
  const data = accountData(env.svm, programData)!;
  return data[12] === 1 ? addressAt(data, 13) : null;
}
