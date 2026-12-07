// A minimal client of the frozen v3 program (Squads MPL): create a multisig, then run instructions
// through a v3 transaction (create, attach, activate, approve, execute one at a time).
import { type Address, type Instruction, type KeyPairSigner, AccountRole, generateKeyPairSigner, getProgramDerivedAddress } from '@solana/kit';

import { concat, pubkey, readU32, string, u16, u32, u8, vec } from './bytes.ts';
import { type Sent, type Svm, SYSTEM_PROGRAM, V3_PROGRAM, accountData, readonly, send, sendOk, signer, writable } from './svm.ts';

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));

const DISCRIMINATORS = {
  create: fromHex('181ec828051c0777'),
  createTransaction: fromHex('e3c135ef377e7069'),
  addInstruction: fromHex('0b4688a6ca37f64a'),
  activateTransaction: fromHex('381100a3870b8720'),
  approveTransaction: fromHex('e02758b5243b9b7a'),
  executeInstruction: fromHex('301228284b4a936e'),
} as const;

const pda = async (seeds: readonly (string | Uint8Array)[]) =>
  (await getProgramDerivedAddress({ programAddress: V3_PROGRAM, seeds: [...seeds] }))[0];

export const v3MultisigPda = (createKey: Address) => pda(['squad', pubkey(createKey), 'multisig']);
export const v3AuthorityPda = (multisig: Address, authorityIndex: number) =>
  pda(['squad', pubkey(multisig), u32(authorityIndex), 'authority']);
const transactionPda = (multisig: Address, index: number) => pda(['squad', pubkey(multisig), u32(index), 'transaction']);
const instructionPda = (transaction: Address, index: number) => pda(['squad', pubkey(transaction), u8(index), 'instruction']);

/** `Ms` layout: discriminator, threshold (u16), authority index (u16), transaction index (u32). */
const transactionIndexOf = (data: Uint8Array) => readU32(data, 12);
const thresholdOf = (data: Uint8Array) => data[8]! | (data[9]! << 8);

export async function createV3Multisig(env: Svm, members: readonly Address[], threshold: number): Promise<Address> {
  const createKey = (await generateKeyPairSigner()).address;
  const multisig = await v3MultisigPda(createKey);
  await sendOk(env, [
    {
      programAddress: V3_PROGRAM,
      accounts: [writable(multisig), signer(env.payer), readonly(SYSTEM_PROGRAM)],
      data: concat(DISCRIMINATORS.create, u16(threshold), pubkey(createKey), vec(members.map(pubkey)), string('')),
    },
  ]);
  return multisig;
}

const isSigner = (role: AccountRole) => role === AccountRole.READONLY_SIGNER || role === AccountRole.WRITABLE_SIGNER;
const isWritable = (role: AccountRole) => role === AccountRole.WRITABLE || role === AccountRole.WRITABLE_SIGNER;

/** A v3 `IncomingInstruction`: the program, the account metas and the data. */
const incoming = (ix: Instruction) =>
  concat(
    pubkey(ix.programAddress),
    vec((ix.accounts ?? []).map((account) => concat(pubkey(account.address), u8(isSigner(account.role) ? 1 : 0), u8(isWritable(account.role) ? 1 : 0)))),
    u32((ix.data ?? new Uint8Array()).length),
    ix.data ?? new Uint8Array(),
  );

/**
 * Runs `instructions` as one v3 transaction of `authorityIndex`, approved by the first `threshold`
 * members, then executes each attached instruction. Returns the first failure or the last result.
 */
export async function runV3(
  env: Svm,
  multisig: Address,
  authorityIndex: number,
  instructions: readonly Instruction[],
  members: readonly KeyPairSigner[],
): Promise<Sent> {
  const [creator] = members;
  if (!creator) throw new Error('no member');
  const data = accountData(env.svm, multisig)!;
  const index = transactionIndexOf(data) + 1;
  const transaction = await transactionPda(multisig, index);
  await sendOk(
    env,
    [
      {
        programAddress: V3_PROGRAM,
        accounts: [writable(multisig), writable(transaction), signer(creator), readonly(SYSTEM_PROGRAM)],
        data: concat(DISCRIMINATORS.createTransaction, u32(authorityIndex)),
      },
    ],
    [creator],
  );
  const attached = await Promise.all(instructions.map((_, i) => instructionPda(transaction, i + 1)));
  for (const [i, ix] of instructions.entries()) {
    await sendOk(
      env,
      [
        {
          programAddress: V3_PROGRAM,
          accounts: [readonly(multisig), writable(transaction), writable(attached[i]!), signer(creator), readonly(SYSTEM_PROGRAM)],
          data: concat(DISCRIMINATORS.addInstruction, incoming(ix)),
        },
      ],
      [creator],
    );
  }
  const vote = (member: KeyPairSigner, discriminator: Uint8Array): Instruction => ({
    programAddress: V3_PROGRAM,
    accounts: [readonly(multisig), writable(transaction), signer(member)],
    data: discriminator,
  });
  await sendOk(env, [vote(creator, DISCRIMINATORS.activateTransaction)], [creator]);
  for (const member of members.slice(0, thresholdOf(data))) {
    await sendOk(env, [vote(member, DISCRIMINATORS.approveTransaction)], [member]);
  }
  let last: Sent | undefined;
  for (const [i, ix] of instructions.entries()) {
    // v3 signs for the authority: it is a plain account in the outer transaction.
    const remaining = (ix.accounts ?? []).map((account) => (isWritable(account.role) ? writable(account.address) : readonly(account.address)));
    last = await send(
      env,
      [
        {
          programAddress: V3_PROGRAM,
          accounts: [writable(multisig), writable(transaction), writable(attached[i]!), signer(creator), readonly(ix.programAddress), ...remaining],
          data: DISCRIMINATORS.executeInstruction,
        },
      ],
      [creator],
    );
    if (!last.ok) return last;
  }
  if (!last) throw new Error('no instruction');
  return last;
}

/** Replaces the keys of a v3 multisig in place: a stand-in for a v3 member change. */
export function setV3Keys(env: Svm, multisig: Address, keys: readonly Address[]) {
  const data = accountData(env.svm, multisig)!;
  const updated = concat(data.slice(0, 54), u32(keys.length), ...keys.map(pubkey));
  const padded = concat(updated, new Uint8Array(Math.max(0, data.length - updated.length)));
  const account = env.svm.getAccount(multisig);
  if (!account.exists) throw new Error('missing multisig');
  env.svm.setAccount({ ...account, data: padded, space: BigInt(padded.length) });
}
