// LiteSVM with the smart account program built from this repository, the mainnet v3 and v4
// programs, and the mainnet Token-2022 snapshot. Every fixture is checked by SHA256SUMS.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  type Address,
  type Instruction,
  type KeyPairSigner,
  type TransactionSigner,
  AccountRole,
  addSignersToTransactionMessage,
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  lamports,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';
import { FailedTransactionMetadata, LiteSVM, type TransactionMetadata } from 'litesvm';

import { accountDiscriminator, concat, pubkey, u128, u64 } from './bytes.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}${path}`);

export const SMART_ACCOUNT_PROGRAM = address('SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG');
export const V4_PROGRAM = address('SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf');
export const V3_PROGRAM = address('SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu');
export const SYSTEM_PROGRAM = address('11111111111111111111111111111111');
export const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const TOKEN_2022_PROGRAM = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const ATA_PROGRAM = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const STAKE_PROGRAM = address('Stake11111111111111111111111111111111111111');
export const VOTE_PROGRAM = address('Vote111111111111111111111111111111111111111');
export const LOADER_V3 = address('BPFLoaderUpgradeab1e11111111111111111111111');
export const CLOCK_SYSVAR = address('SysvarC1ock11111111111111111111111111111111');
export const RENT_SYSVAR = address('SysvarRent111111111111111111111111111111111');

export const SOL = 1_000_000_000n;

export const meta = (addr: Address, role: AccountRole) => ({ address: addr, role });
export const writable = (addr: Address) => meta(addr, AccountRole.WRITABLE);
export const readonly = (addr: Address) => meta(addr, AccountRole.READONLY);
export const signer = (s: TransactionSigner, isWritable = true) => ({
  address: s.address,
  role: isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER,
  signer: s,
});

export type Svm = {
  readonly svm: LiteSVM;
  readonly payer: KeyPairSigner;
  readonly treasury: Address;
  readonly programConfig: Address;
};

/** A fresh LiteSVM with every program and both program configs. `fee`: the creation fee. */
export async function setup(fee = 0n): Promise<Svm> {
  const svm = new LiteSVM();
  svm.addProgram(SMART_ACCOUNT_PROGRAM, read('../../target/deploy/squads_smart_account_program.so'));
  svm.addProgram(V4_PROGRAM, read('fixtures/v4-mainnet/squads_v4.so'));
  svm.addProgram(V3_PROGRAM, read('fixtures/v3-mainnet/squads_mpl.so'));
  svm.addProgram(TOKEN_2022_PROGRAM, read('fixtures/v4-mainnet/spl_token_2022.so'));

  const v4Config = JSON.parse(read('fixtures/v4-mainnet/program_config.json').toString()) as {
    pubkey: string;
    account: { lamports: number; data: [string, string] };
  };
  setRaw(svm, address(v4Config.pubkey), V4_PROGRAM, Buffer.from(v4Config.account.data[0], 'base64'));

  const payer = await generateKeyPairSigner();
  svm.airdrop(payer.address, lamports(1_000n * SOL));
  const treasury = (await generateKeyPairSigner()).address;
  const authority = (await generateKeyPairSigner()).address;
  const programConfig = await smartAccountProgramConfigPda();
  setRaw(
    svm,
    programConfig,
    SMART_ACCOUNT_PROGRAM,
    concat(accountDiscriminator('ProgramConfig'), u128(7n), pubkey(authority), u64(fee), pubkey(treasury), new Uint8Array(64)),
  );
  return { svm, payer, treasury, programConfig };
}

export async function smartAccountProgramConfigPda(): Promise<Address> {
  const { getProgramDerivedAddress } = await import('@solana/kit');
  const [pda] = await getProgramDerivedAddress({ programAddress: SMART_ACCOUNT_PROGRAM, seeds: ['smart_account', 'program_config'] });
  return pda;
}

export function setRaw(svm: LiteSVM, addr: Address, owner: Address, data: Uint8Array, balance?: bigint, executable = false) {
  svm.setAccount({
    address: addr,
    data,
    executable,
    lamports: lamports(balance ?? svm.minimumBalanceForRentExemption(BigInt(data.length))),
    programAddress: owner,
    space: BigInt(data.length),
  });
}

export const accountData = (svm: LiteSVM, addr: Address): Uint8Array | null => {
  const account = svm.getAccount(addr);
  return account.exists ? Uint8Array.from(account.data) : null;
};

export const balance = (svm: LiteSVM, addr: Address): bigint => svm.getBalance(addr) ?? 0n;

export type Sent =
  | { readonly ok: true; readonly meta: TransactionMetadata; readonly logs: readonly string[] }
  | { readonly ok: false; readonly logs: readonly string[]; readonly error: string };

/** Signs and runs one transaction. A failure is returned, not thrown. */
export async function send(
  env: Svm,
  instructions: readonly Instruction[],
  extraSigners: readonly TransactionSigner[] = [],
  feePayer: KeyPairSigner = env.payer,
): Promise<Sent> {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: env.svm.latestBlockhash(), lastValidBlockHeight: 0n }, m),
    (m) => appendTransactionMessageInstructions([...instructions], m),
    (m) => setTransactionMessageComputeUnitLimit(1_400_000, m),
    (m) => addSignersToTransactionMessage([...extraSigners], m),
  );
  const result = env.svm.sendTransaction(await signTransactionMessageWithSigners(message));
  env.svm.expireBlockhash();
  if (result instanceof FailedTransactionMetadata) {
    return { ok: false, logs: result.meta().logs(), error: result.toString() };
  }
  return { ok: true, meta: result, logs: result.logs() };
}

/** Runs one transaction and fails the test if it fails. */
export async function sendOk(
  env: Svm,
  instructions: readonly Instruction[],
  extraSigners: readonly TransactionSigner[] = [],
  feePayer?: KeyPairSigner,
): Promise<TransactionMetadata> {
  const result = await send(env, instructions, extraSigners, feePayer);
  if (!result.ok) assert.fail(`transaction failed: ${result.error}\n${result.logs.join('\n')}`);
  return result.meta;
}

/** Asserts that `result` failed with the Anchor error `name`, or a log line that holds `name`. */
export function assertFails(result: Sent, name: string) {
  assert.equal(result.ok, false, `expected ${name}, but the transaction succeeded`);
  const found = result.logs.some((line) => line.includes(`Error Code: ${name}.`) || line.includes(name));
  assert.ok(found, `expected ${name}, got:\n${result.logs.join('\n')}`);
}

export async function fundedSigner(env: Svm, sol = 10n): Promise<KeyPairSigner> {
  const s = await generateKeyPairSigner();
  env.svm.airdrop(s.address, lamports(sol * SOL));
  return s;
}
