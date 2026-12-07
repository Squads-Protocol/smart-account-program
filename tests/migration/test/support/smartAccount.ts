// A client of the smart account migration instructions: the successor PDAs, the instruction
// builders, and decoders for the successor settings and the migration events.
import { type Address, type Instruction, AccountRole, getProgramDerivedAddress } from '@solana/kit';

import {
  addressAt,
  bool,
  concat,
  ixDiscriminator,
  option,
  pubkey,
  readU16,
  readU32,
  readU64,
  sha256,
  string,
  u128,
  u32,
  u64,
  u8,
  vec,
} from './bytes.ts';
import {
  type Sent,
  type Svm,
  ATA_PROGRAM,
  CLOCK_SYSVAR,
  LOADER_V3,
  SMART_ACCOUNT_PROGRAM,
  STAKE_PROGRAM,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  V3_PROGRAM,
  V4_PROGRAM,
  VOTE_PROGRAM,
  meta,
  readonly,
  writable,
} from './svm.ts';
import { v3AuthorityPda } from './v3.ts';
import { v4VaultPda } from './v4.ts';

export type Lineage = 'v4' | 'v3';
const sourceProgram = (lineage: Lineage) => (lineage === 'v4' ? V4_PROGRAM : V3_PROGRAM);

/** The successor seed: the low 16 bytes (LE) of sha256(tag, program, multisig), top bit set. */
export function successorSeed(lineage: Lineage, multisig: Address): bigint {
  const hash = sha256('smart_account_migration_successor', pubkey(sourceProgram(lineage)), pubkey(multisig));
  const low = [...hash.slice(0, 16)].reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
  return low | (1n << 127n);
}

const pda = async (seeds: readonly (string | Uint8Array)[]) =>
  (await getProgramDerivedAddress({ programAddress: SMART_ACCOUNT_PROGRAM, seeds: [...seeds] }))[0];

export const successorSettingsPda = (lineage: Lineage, multisig: Address) =>
  pda(['smart_account', 'settings', u128(successorSeed(lineage, multisig))]);
export const smartAccountPda = (settings: Address, index: number) =>
  pda(['smart_account', pubkey(settings), 'smart_account', u8(index)]);

/** The source vault: v4 vault `index`, or v3 authority `index`. */
export const sourceVaultPda = (lineage: Lineage, multisig: Address, index: number) =>
  lineage === 'v4' ? v4VaultPda(multisig, index) : v3AuthorityPda(multisig, index);

/** The successor smart account of a source vault: same index (v4), or `index - 1` (v3). */
export async function destinationPda(lineage: Lineage, multisig: Address, index: number): Promise<Address> {
  const settings = await successorSettingsPda(lineage, multisig);
  return smartAccountPda(settings, lineage === 'v4' ? index : index - 1);
}

const memo = (value: string | undefined) => option(value === undefined ? null : string(value));
const hint = (value: number | undefined) => option(value === undefined ? null : u8(value));
// The source vault signs through the source program: the outer transaction passes it unsigned.
const vaultSigner = (vault: Address) => meta(vault, AccountRole.WRITABLE_SIGNER);

/** The arguments common to every builder. `index`: the v4 vault index or the v3 authority index. */
export type Source = {
  readonly lineage: Lineage;
  readonly multisig: Address;
  readonly index: number;
  /** v4 only: the vault index of the v4 `config_authority`. */
  readonly configAuthorityVault?: number;
  readonly memo?: string;
};

/** The leading arguments: `vault_index` and the hint (v4), or `authority_index` (v3). */
const head = (source: Source) =>
  source.lineage === 'v4' ? concat(u8(source.index), hint(source.configAuthorityVault)) : u32(source.index);

export async function createSmartAccountFrom(env: Svm, source: Source & { readonly maxCreationFee: bigint }): Promise<Instruction> {
  const vault = await sourceVaultPda(source.lineage, source.multisig, source.index);
  const settings = await successorSettingsPda(source.lineage, source.multisig);
  return {
    programAddress: SMART_ACCOUNT_PROGRAM,
    accounts: [
      readonly(env.programConfig),
      writable(env.treasury),
      readonly(source.multisig),
      vaultSigner(vault),
      writable(settings),
      readonly(SYSTEM_PROGRAM),
      readonly(SMART_ACCOUNT_PROGRAM),
    ],
    data: concat(
      ixDiscriminator(`create_smart_account_from_${source.lineage}`),
      head(source),
      u64(source.maxCreationFee),
      memo(source.memo),
    ),
  };
}

/** The `MigrationAccountsV4` / `MigrationAccountsV3` accounts, in order. */
async function migrationAccounts(source: Source) {
  const vault = await sourceVaultPda(source.lineage, source.multisig, source.index);
  const settings = await successorSettingsPda(source.lineage, source.multisig);
  const destination = await destinationPda(source.lineage, source.multisig, source.index);
  return [readonly(source.multisig), vaultSigner(vault), readonly(settings), writable(destination), readonly(SMART_ACCOUNT_PROGRAM)];
}

async function migrate(
  source: Source,
  scope: string,
  args: Uint8Array,
  programs: readonly Address[],
  items: readonly Address[],
): Promise<Instruction> {
  return {
    programAddress: SMART_ACCOUNT_PROGRAM,
    accounts: [...(await migrationAccounts(source)), ...programs.map(readonly), ...items.map(writable)],
    data: concat(ixDiscriminator(`migrate_${source.lineage}_${scope}`), head(source), args, memo(source.memo)),
  };
}

export const migrateSol = (source: Source & { readonly keep?: bigint }) =>
  migrate(source, 'sol', u64(source.keep ?? 0n), [SYSTEM_PROGRAM], []);

/** One token: the source token account, its mint and the successor ATA (from `ata`). */
export type TokenItem = { readonly account: Address; readonly mint: Address; readonly destination: Address };

export async function migrateTokens(
  source: Source & { readonly tokenProgram?: Address; readonly closeSource?: boolean; readonly items: readonly TokenItem[] },
): Promise<Instruction> {
  const ix = await migrate(
    source,
    'tokens',
    bool(source.closeSource ?? false),
    [source.tokenProgram ?? TOKEN_PROGRAM, ATA_PROGRAM, SYSTEM_PROGRAM],
    [],
  );
  // The mint of each item is read-only.
  const items = source.items.flatMap((item) => [writable(item.account), readonly(item.mint), writable(item.destination)]);
  return { ...ix, accounts: [...(ix.accounts ?? []), ...items] };
}

/** The `TokenAuthorityKind` values, in the program's order. */
export const TOKEN_AUTHORITY_KINDS = [
  'MintTokens',
  'FreezeAccount',
  'AccountOwner',
  'CloseAccount',
  'TransferFeeConfig',
  'WithheldWithdraw',
  'CloseMint',
  'InterestRate',
  'PermanentDelegate',
  'ConfidentialTransferMint',
  'TransferHookProgramId',
  'ConfidentialTransferFeeConfig',
  'MetadataPointer',
  'GroupPointer',
  'GroupMemberPointer',
  'ScaledUiAmount',
  'Pause',
  'PermissionedBurn',
  'MetadataUpdate',
] as const;
export type TokenAuthorityKind = (typeof TOKEN_AUTHORITY_KINDS)[number];
const kindIndex = (kind: TokenAuthorityKind) => TOKEN_AUTHORITY_KINDS.indexOf(kind);

export const migrateTokenAuthorities = (
  source: Source & {
    readonly tokenProgram?: Address;
    readonly items: readonly { readonly account: Address; readonly kind: TokenAuthorityKind }[];
  },
) =>
  migrate(
    source,
    'token_authorities',
    vec(source.items.map((item) => u8(kindIndex(item.kind)))),
    [source.tokenProgram ?? TOKEN_PROGRAM],
    source.items.map((item) => item.account),
  );

export const migrateStakes = (source: Source & { readonly items: readonly Address[] }) =>
  migrate(source, 'stakes', new Uint8Array(), [CLOCK_SYSVAR, STAKE_PROGRAM], source.items);

export const migrateVoteAccounts = (source: Source & { readonly items: readonly Address[] }) =>
  migrate(source, 'vote_accounts', new Uint8Array(), [CLOCK_SYSVAR, VOTE_PROGRAM], source.items);

export const migratePrograms = (source: Source & { readonly items: readonly Address[] }) =>
  migrate(source, 'programs', new Uint8Array(), [LOADER_V3], source.items);

export type Signer = { readonly key: Address; readonly mask: number };

/** The `Settings` fields that the tests compare with the source governance. */
export function decodeSettings(data: Uint8Array) {
  const settingsAuthority = addressAt(data, 24);
  const threshold = readU16(data, 56);
  const timeLock = readU32(data, 58);
  const transactionIndex = readU64(data, 62);
  const archivalAt = 78;
  const afterArchival = archivalAt + (data[archivalAt] === 1 ? 33 : 1);
  const bump = data[afterArchival + 8]!;
  const signersAt = afterArchival + 9;
  const signers: Signer[] = Array.from({ length: readU32(data, signersAt) }, (_, i) => {
    const at = signersAt + 4 + i * 33;
    return { key: addressAt(data, at), mask: data[at + 32]! };
  });
  return { settingsAuthority, threshold, timeLock, transactionIndex, bump, signers };
}

const SKIP_REASONS = ['Empty', 'Missing', 'NotAuthority', 'Frozen', 'Locked', 'Unsupported'] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];
const ASSET_KINDS = [
  'Sol',
  'Token',
  'TokenAuthority',
  'StakeStaker',
  'StakeWithdrawer',
  'StakeCustodian',
  'VoteWithdrawer',
  'UpgradeAuthority',
] as const;
const SCOPES = ['Sol', 'Tokens', 'TokenAuthorities', 'Stakes', 'VoteAccounts', 'Programs'] as const;

export type Outcome = {
  readonly kind: string;
  readonly account: Address;
  readonly result: { readonly moved: bigint; readonly closed: boolean } | { readonly skipped: SkipReason };
};

export type MigrationEvent = {
  readonly type: 'Migration';
  readonly scope: (typeof SCOPES)[number];
  readonly settings: Address;
  readonly sourceMultisig: Address;
  readonly source: { readonly lineage: Lineage; readonly index: number };
  readonly accountIndex: number;
  readonly sourceVault: Address;
  readonly smartAccount: Address;
  readonly outcomes: readonly Outcome[];
  readonly memo: string | null;
};

export type CreateFromEvent = {
  readonly type: 'CreateFrom';
  readonly settings: Address;
  readonly sourceMultisig: Address;
  readonly source: { readonly lineage: Lineage; readonly index: number };
  readonly sourceVault: Address;
  readonly creationFee: bigint;
  readonly memo: string | null;
};

/** A forward-only reader of borsh data. */
function reader(data: Uint8Array) {
  let at = 0;
  const take = (size: number) => {
    const slice = data.slice(at, at + size);
    at += size;
    return slice;
  };
  const self = {
    u8: () => take(1)[0]!,
    u32: () => readU32(take(4), 0),
    u64: () => readU64(take(8), 0),
    address: () => addressAt(take(32), 0),
    bool: () => take(1)[0] === 1,
    string: () => new TextDecoder().decode(take(self.u32())),
    option: <T>(read: () => T): T | null => (self.u8() === 1 ? read() : null),
  };
  return self;
}

type Reader = ReturnType<typeof reader>;
const readSource = (r: Reader) =>
  r.u8() === 0 ? { lineage: 'v4' as const, index: r.u8() } : { lineage: 'v3' as const, index: r.u32() };

function readOutcome(r: Reader): Outcome {
  const kindTag = ASSET_KINDS[r.u8()] ?? 'Unknown';
  const kind = kindTag === 'TokenAuthority' ? `TokenAuthority:${TOKEN_AUTHORITY_KINDS[r.u8()]}` : kindTag;
  const account = r.address();
  const result = r.u8() === 0 ? { moved: r.u64(), closed: r.bool() } : { skipped: SKIP_REASONS[r.u8()]! };
  return { kind, account, result };
}

const CREATE_FROM_VARIANT = 13;
const MIGRATION_VARIANT = 14;

function decodeEvent(event: Uint8Array): MigrationEvent | CreateFromEvent | null {
  const r = reader(event);
  const variant = r.u8();
  if (variant === CREATE_FROM_VARIANT) {
    return {
      type: 'CreateFrom',
      settings: r.address(),
      sourceMultisig: r.address(),
      source: readSource(r),
      sourceVault: r.address(),
      creationFee: r.u64(),
      memo: r.option(r.string),
    };
  }
  if (variant !== MIGRATION_VARIANT) return null;
  return {
    type: 'Migration',
    scope: SCOPES[r.u8()]!,
    settings: r.address(),
    sourceMultisig: r.address(),
    source: readSource(r),
    accountIndex: r.u8(),
    sourceVault: r.address(),
    smartAccount: r.address(),
    outcomes: Array.from({ length: r.u32() }, () => readOutcome(r)),
    memo: r.option(r.string),
  };
}

const LOG_EVENT = ixDiscriminator('log_event');
const startsWith = (data: Uint8Array, prefix: Uint8Array) => prefix.every((byte, i) => data[i] === byte);

/** The migration events of a transaction, from its `log_event` self-CPIs, in order. */
export function migrationEvents(sent: Sent): readonly (MigrationEvent | CreateFromEvent)[] {
  if (!sent.ok) return [];
  return sent.meta
    .innerInstructions()
    .flat()
    .map((inner) => inner.instruction().data())
    .filter((data) => startsWith(data, LOG_EVENT))
    .map((data) => decodeEvent(data.slice(LOG_EVENT.length + 4)))
    .filter((event): event is MigrationEvent | CreateFromEvent => event !== null);
}

/** The one `MigrationEvent` of a transaction. */
export function migrationEvent(sent: Sent): MigrationEvent {
  const events = migrationEvents(sent).filter((event): event is MigrationEvent => event.type === 'Migration');
  if (events.length !== 1) throw new Error(`expected one MigrationEvent, got ${events.length}`);
  return events[0]!;
}
