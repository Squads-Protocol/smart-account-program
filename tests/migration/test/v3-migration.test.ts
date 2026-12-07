// End-to-end v3 migration: the mainnet v3 program signs for its authority in an approved v3
// transaction. v3 authority `n` maps to the successor smart account `n - 1`.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type Address, type Instruction, type KeyPairSigner, AccountRole, generateKeyPairSigner, lamports } from '@solana/kit';

import { ataPda, plantMint, plantStake, plantTokenAccount, readStake, readTokenAccount } from './support/assets.ts';
import { addressAt, readU32 } from './support/bytes.ts';
import {
  type Source,
  createSmartAccountFrom,
  decodeSettings,
  destinationPda,
  migrateSol,
  migrateStakes,
  migrateTokens,
  migrationEvent,
  migrationEvents,
  successorSettingsPda,
} from './support/smartAccount.ts';
import { type Svm, SOL, accountData, assertFails, balance, fundedSigner, send, setup } from './support/svm.ts';
import { createV3Multisig, runV3, setV3Keys, v3AuthorityPda } from './support/v3.ts';

const V3_KEYS_OFFSET = 54;
const v3Keys = (data: Uint8Array) =>
  Array.from({ length: readU32(data, V3_KEYS_OFFSET) }, (_, i) => addressAt(data, V3_KEYS_OFFSET + 4 + i * 32));

type World = {
  readonly env: Svm;
  readonly members: readonly KeyPairSigner[];
  readonly multisig: Address;
  readonly settings: Address;
  /** v3 authority 1 and its successor smart account 0. */
  readonly authority: Address;
  readonly destination: Address;
  readonly source: Source;
  readonly run: (authorityIndex: number, ...instructions: readonly Instruction[]) => ReturnType<typeof runV3>;
};

/** A 2-of-3 v3 multisig with 20 SOL in authorities 1 and 2. `created`: the successor exists. */
async function world(options: { readonly created?: boolean } = {}): Promise<World> {
  const env = await setup();
  const members = await Promise.all([1, 2, 3].map(() => fundedSigner(env)));
  const multisig = await createV3Multisig(env, members.map((member) => member.address), 2);
  const authority = await v3AuthorityPda(multisig, 1);
  env.svm.airdrop(authority, lamports(20n * SOL));
  env.svm.airdrop(await v3AuthorityPda(multisig, 2), lamports(20n * SOL));
  const settings = await successorSettingsPda('v3', multisig);
  const destination = await destinationPda('v3', multisig, 1);
  const source: Source = { lineage: 'v3', multisig, index: 1 };
  const run = (authorityIndex: number, ...instructions: readonly Instruction[]) =>
    runV3(env, multisig, authorityIndex, instructions, members);
  if (options.created ?? true) {
    const created = await run(1, await createSmartAccountFrom(env, { ...source, maxCreationFee: 0n }));
    assert.ok(created.ok, created.ok ? '' : created.logs.join('\n'));
  }
  return { env, members, multisig, settings, authority, destination, source, run };
}

const ok = <T extends { ok: boolean; logs: readonly string[] }>(sent: T) => {
  assert.ok(sent.ok, `transaction failed:\n${sent.logs.join('\n')}`);
  return sent;
};

describe('create_smart_account_from_v3', () => {
  it('creates the successor with the v3 keys, every permission and no time lock', async () => {
    const w = await world({ created: false });

    const sent = ok(await w.run(1, await createSmartAccountFrom(w.env, { ...w.source, maxCreationFee: 0n })));

    const settings = decodeSettings(accountData(w.env.svm, w.settings)!);
    const keys = v3Keys(accountData(w.env.svm, w.multisig)!);
    assert.deepEqual(settings.signers.map((signer) => signer.key), keys);
    w.members.forEach((member) => assert.ok(keys.includes(member.address)));
    assert.ok(settings.signers.every((signer) => signer.mask === 7));
    assert.equal(settings.threshold, 2);
    assert.equal(settings.timeLock, 0);
    assert.equal(settings.settingsAuthority, '11111111111111111111111111111111');
    const createFrom = migrationEvents(sent).find((event) => event.type === 'CreateFrom');
    assert.ok(createFrom && createFrom.type === 'CreateFrom');
    assert.deepEqual(createFrom.source, { lineage: 'v3', index: 1 });
    assert.equal(createFrom.sourceVault, w.authority);
  });

  it('fails for a v3 multisig given to the v4 instruction', async () => {
    const w = await world({ created: false });
    const ix = await createSmartAccountFrom(w.env, { lineage: 'v4', multisig: w.multisig, index: 0, maxCreationFee: 0n });
    // v3 signs only for its own authority: put it where the v4 vault goes.
    const [, , , vault] = ix.accounts ?? [];
    const swapped = {
      ...ix,
      accounts: (ix.accounts ?? []).map((account) => (account === vault ? { ...account, address: w.authority } : account)),
    };
    assertFails(await w.run(1, swapped), 'IllegalAccountOwner');
  });
});

describe('v3 migrate instructions', () => {
  it('moves the SOL of authority n to smart account n - 1', async () => {
    const w = await world();
    const before = balance(w.env.svm, w.authority);

    const sent = ok(await w.run(1, await migrateSol(w.source)));
    const second = { ...w.source, index: 2 };
    const sentSecond = ok(await w.run(2, await migrateSol(second)));

    assert.equal(balance(w.env.svm, w.authority), 0n);
    assert.equal(balance(w.env.svm, w.destination), before);
    const event = migrationEvent(sent);
    assert.deepEqual(event.source, { lineage: 'v3', index: 1 });
    assert.equal(event.accountIndex, 0);
    const eventSecond = migrationEvent(sentSecond);
    assert.equal(eventSecond.accountIndex, 1);
    assert.equal(eventSecond.smartAccount, await destinationPda('v3', w.multisig, 2));
  });

  it('moves tokens and stake roles', async () => {
    const w = await world();
    const mint = await plantMint(w.env);
    const account = await plantTokenAccount(w.env, { mint, owner: w.authority, amount: 42n });
    const destination = await ataPda(w.destination, mint);
    const stake = await plantStake(w.env, { staker: w.authority, withdrawer: w.authority });

    ok(await w.run(1, await migrateTokens({ ...w.source, items: [{ account, mint, destination }] })));
    ok(await w.run(1, await migrateStakes({ ...w.source, items: [stake] })));

    assert.equal(readTokenAccount(w.env, destination)?.amount, 42n);
    assert.equal(readStake(w.env, stake).staker, w.destination);
    assert.equal(readStake(w.env, stake).withdrawer, w.destination);
  });
});

describe('v3 migration guards', () => {
  it('fails for authority index 257', async () => {
    const w = await world();
    const authority = await v3AuthorityPda(w.multisig, 257);
    w.env.svm.airdrop(authority, lamports(SOL));
    assertFails(await w.run(257, await migrateSol({ ...w.source, index: 257 })), 'MigrationInvalidAuthorityIndex');
  });

  it('fails when the v3 authority did not sign', async () => {
    const w = await world();
    const ix = await migrateSol(w.source);
    const unsigned = {
      ...ix,
      accounts: (ix.accounts ?? []).map((account) =>
        account.address === w.authority ? { address: account.address, role: AccountRole.WRITABLE } : account,
      ),
    };
    assertFails(await send(w.env, [unsigned]), 'AccountNotSigner');
  });

  it('fails after the v3 keys change', async () => {
    const w = await world();
    const keys = v3Keys(accountData(w.env.svm, w.multisig)!);
    const newcomer = (await generateKeyPairSigner()).address;
    setV3Keys(w.env, w.multisig, [...keys, newcomer].sort());
    assertFails(await w.run(1, await migrateSol(w.source)), 'MigrationGovernanceMismatch');
  });
});
