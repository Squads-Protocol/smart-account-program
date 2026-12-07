// A minimal client of the frozen v4 program: create a multisig, then run instructions through a
// vault transaction (create, propose, approve, execute). Hand-written from the v4 source.
import {
  type Address,
  type Instruction,
  type KeyPairSigner,
  AccountRole,
  getProgramDerivedAddress,
} from '@solana/kit';

import { bool, concat, ixDiscriminator, option, pubkey, readU64, string, u16, u32, u64, u8, vec } from './bytes.ts';
import {
  type Svm,
  SYSTEM_PROGRAM,
  V4_PROGRAM,
  accountData,
  readonly,
  send,
  sendOk,
  signer,
  writable,
  type Sent,
} from './svm.ts';
import { addressAt } from './bytes.ts';

const V4_PROGRAM_CONFIG_TREASURY_OFFSET = 8 + 32 + 8;

const pda = async (seeds: readonly (string | Uint8Array)[]) =>
  (await getProgramDerivedAddress({ programAddress: V4_PROGRAM, seeds: [...seeds] }))[0];

export const v4ProgramConfigPda = () => pda(['multisig', 'program_config']);
export const v4MultisigPda = (createKey: Address) => pda(['multisig', 'multisig', pubkey(createKey)]);
export const v4VaultPda = (multisig: Address, index: number) => pda(['multisig', pubkey(multisig), 'vault', u8(index)]);
const transactionPda = (multisig: Address, index: bigint) => pda(['multisig', pubkey(multisig), 'transaction', u64(index)]);
const proposalPda = (multisig: Address, index: bigint) =>
  pda(['multisig', pubkey(multisig), 'transaction', u64(index), 'proposal']);

export const ALL_PERMISSIONS = 7;

export type V4Member = { readonly key: Address; readonly mask: number };

/** The v4 `Multisig` fields that the tests read. */
export function decodeV4Multisig(data: Uint8Array) {
  const configAuthority = addressAt(data, 40);
  const threshold = data[72]! | (data[73]! << 8);
  const transactionIndex = readU64(data, 78);
  return { configAuthority, threshold, transactionIndex };
}

export async function createV4Multisig(
  env: Svm,
  input: {
    readonly members: readonly V4Member[];
    readonly threshold: number;
    readonly configAuthority?: Address;
    readonly timeLock?: number;
    readonly createKey?: KeyPairSigner;
  },
): Promise<{ multisig: Address; createKey: KeyPairSigner }> {
  const { generateKeyPairSigner } = await import('@solana/kit');
  const createKey = input.createKey ?? (await generateKeyPairSigner());
  const multisig = await v4MultisigPda(createKey.address);
  const programConfig = await v4ProgramConfigPda();
  const treasury = addressAt(accountData(env.svm, programConfig)!, V4_PROGRAM_CONFIG_TREASURY_OFFSET);
  const members = [...input.members].sort((a, b) => Buffer.compare(pubkey(a.key), pubkey(b.key)));
  const data = concat(
    ixDiscriminator('multisig_create_v2'),
    option(input.configAuthority ? pubkey(input.configAuthority) : null),
    u16(input.threshold),
    vec(members.map((member) => concat(pubkey(member.key), u8(member.mask)))),
    u32(input.timeLock ?? 0),
    option(null),
    option(null),
  );
  await sendOk(
    env,
    [
      {
        programAddress: V4_PROGRAM,
        accounts: [
          readonly(programConfig),
          writable(treasury),
          writable(multisig),
          signer(createKey, false),
          signer(env.payer),
          readonly(SYSTEM_PROGRAM),
        ],
        data,
      },
    ],
    [createKey],
  );
  return { multisig, createKey };
}

type Key = { readonly address: Address; readonly signer: boolean; readonly writable: boolean };

/** v4 `TransactionMessage` bytes for `instructions` that `vault` signs, and its ordered keys. */
export function compileVaultMessage(vault: Address, instructions: readonly Instruction[]) {
  const keys = new Map<Address, Key>([[vault, { address: vault, signer: true, writable: true }]]);
  const add = (addr: Address, isSigner: boolean, isWritable: boolean) => {
    const known = keys.get(addr);
    keys.set(addr, {
      address: addr,
      signer: (known?.signer ?? false) || isSigner,
      writable: (known?.writable ?? false) || isWritable,
    });
  };
  instructions.forEach((ix) => {
    (ix.accounts ?? []).forEach((account) =>
      add(
        account.address,
        account.role === AccountRole.READONLY_SIGNER || account.role === AccountRole.WRITABLE_SIGNER,
        account.role === AccountRole.WRITABLE || account.role === AccountRole.WRITABLE_SIGNER,
      ),
    );
    add(ix.programAddress, false, false);
  });
  const rank = (key: Key) => (key.signer ? 0 : 2) + (key.writable ? 0 : 1);
  const ordered = [...keys.values()].sort((a, b) => rank(a) - rank(b));
  const index = (addr: Address) => ordered.findIndex((key) => key.address === addr);
  const count = (predicate: (key: Key) => boolean) => ordered.filter(predicate).length;
  const compiled = instructions.map((ix) => {
    const accounts = (ix.accounts ?? []).map((account) => index(account.address));
    const ixData = ix.data ?? new Uint8Array();
    return concat(u8(index(ix.programAddress)), u8(accounts.length), accounts, u16(ixData.length), ixData);
  });
  const message = concat(
    u8(count((key) => key.signer)),
    u8(count((key) => key.signer && key.writable)),
    u8(count((key) => !key.signer && key.writable)),
    u8(ordered.length),
    ...ordered.map((key) => pubkey(key.address)),
    u8(compiled.length),
    ...compiled,
    u8(0),
  );
  return { message, keys: ordered };
}

/**
 * Runs `instructions` as one v4 vault transaction of `vaultIndex`: `members[0]` creates and
 * proposes it, the first `threshold` members approve, and `members[0]` executes it.
 */
export async function runV4(
  env: Svm,
  multisig: Address,
  vaultIndex: number,
  instructions: readonly Instruction[],
  members: readonly KeyPairSigner[],
): Promise<Sent> {
  const vault = await v4VaultPda(multisig, vaultIndex);
  const { threshold, transactionIndex } = decodeV4Multisig(accountData(env.svm, multisig)!);
  const index = transactionIndex + 1n;
  const transaction = await transactionPda(multisig, index);
  const proposal = await proposalPda(multisig, index);
  const [creator] = members;
  if (!creator) throw new Error('no member');
  const { message, keys } = compileVaultMessage(vault, instructions);

  await sendOk(
    env,
    [
      {
        programAddress: V4_PROGRAM,
        accounts: [writable(multisig), writable(transaction), signer(creator, false), signer(env.payer), readonly(SYSTEM_PROGRAM)],
        data: concat(ixDiscriminator('vault_transaction_create'), u8(vaultIndex), u8(0), u32(message.length), message, option(null)),
      },
      {
        programAddress: V4_PROGRAM,
        accounts: [readonly(multisig), writable(proposal), signer(creator, false), signer(env.payer), readonly(SYSTEM_PROGRAM)],
        data: concat(ixDiscriminator('proposal_create'), u64(index), bool(false)),
      },
    ],
    [creator],
  );
  for (const member of members.slice(0, threshold)) {
    await sendOk(
      env,
      [
        {
          programAddress: V4_PROGRAM,
          accounts: [readonly(multisig), signer(member), writable(proposal)],
          data: concat(ixDiscriminator('proposal_approve'), option(null)),
        },
      ],
      [member],
    );
  }
  // v4 signs for the vault: the vault is a plain account in the outer transaction.
  const remaining = keys.map((key) => (key.writable ? writable(key.address) : readonly(key.address)));
  return send(
    env,
    [
      {
        programAddress: V4_PROGRAM,
        accounts: [readonly(multisig), writable(proposal), readonly(transaction), signer(creator, false), ...remaining],
        data: ixDiscriminator('vault_transaction_execute'),
      },
    ],
    [creator],
  );
}

/** A v4 config transaction that adds `member`, run by `members`. */
export async function v4AddMember(env: Svm, multisig: Address, member: V4Member, members: readonly KeyPairSigner[]) {
  const { threshold, transactionIndex } = decodeV4Multisig(accountData(env.svm, multisig)!);
  const index = transactionIndex + 1n;
  const transaction = await transactionPda(multisig, index);
  const proposal = await proposalPda(multisig, index);
  const [creator] = members;
  if (!creator) throw new Error('no member');
  // ConfigAction::AddMember (variant 0) { new_member: Member }.
  const actions = vec([concat(u8(0), pubkey(member.key), u8(member.mask))]);
  await sendOk(
    env,
    [
      {
        programAddress: V4_PROGRAM,
        accounts: [writable(multisig), writable(transaction), signer(creator, false), signer(env.payer), readonly(SYSTEM_PROGRAM)],
        data: concat(ixDiscriminator('config_transaction_create'), actions, option(null)),
      },
      {
        programAddress: V4_PROGRAM,
        accounts: [readonly(multisig), writable(proposal), signer(creator, false), signer(env.payer), readonly(SYSTEM_PROGRAM)],
        data: concat(ixDiscriminator('proposal_create'), u64(index), bool(false)),
      },
    ],
    [creator],
  );
  for (const approver of members.slice(0, threshold)) {
    await sendOk(
      env,
      [
        {
          programAddress: V4_PROGRAM,
          accounts: [readonly(multisig), signer(approver), writable(proposal)],
          data: concat(ixDiscriminator('proposal_approve'), option(null)),
        },
      ],
      [approver],
    );
  }
  await sendOk(
    env,
    [
      {
        programAddress: V4_PROGRAM,
        accounts: [
          writable(multisig),
          signer(creator, false),
          writable(proposal),
          readonly(transaction),
          signer(env.payer),
          readonly(SYSTEM_PROGRAM),
        ],
        data: ixDiscriminator('config_transaction_execute'),
      },
    ],
    [creator],
  );
}

export { string };
