// End-to-end v4 migration: the mainnet v4 program signs for its vault in an approved vault
// transaction, and the smart account program moves each asset class to the successor.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type Address, type Instruction, type KeyPairSigner, AccountRole, generateKeyPairSigner, lamports } from '@solana/kit';

import {
  ataPda,
  createVoteAccount,
  ext,
  plantMint,
  plantProgramData,
  plantStake,
  plantTokenAccount,
  readExtensionKey,
  readMintAuthority,
  readStake,
  readTokenAccount,
  readUpgradeAuthority,
  readVoteWithdrawer,
} from './support/assets.ts';
import {
  type Source,
  createSmartAccountFrom,
  decodeSettings,
  migratePrograms,
  migrateSol,
  migrateStakes,
  migrateTokenAuthorities,
  migrateTokens,
  migrateVoteAccounts,
  migrationEvent,
  migrationEvents,
  smartAccountPda,
  successorSettingsPda,
} from './support/smartAccount.ts';
import {
  type Svm,
  SOL,
  STAKE_PROGRAM,
  TOKEN_2022_PROGRAM,
  accountData,
  assertFails,
  balance,
  fundedSigner,
  send,
  setup,
} from './support/svm.ts';
import { ALL_PERMISSIONS, createV4Multisig, runV4, v4AddMember, v4VaultPda } from './support/v4.ts';

type World = {
  readonly env: Svm;
  readonly members: readonly KeyPairSigner[];
  readonly multisig: Address;
  readonly vault: Address;
  readonly settings: Address;
  readonly destination: Address;
  readonly source: Source;
  /** Runs `instructions` in an approved v4 vault transaction of vault 0. */
  readonly run: (...instructions: readonly Instruction[]) => ReturnType<typeof runV4>;
};

/** A 2-of-3 v4 multisig with 50 SOL in vault 0. `created`: the successor exists. */
async function world(options: { readonly fee?: bigint; readonly created?: boolean } = {}): Promise<World> {
  const env = await setup(options.fee ?? 0n);
  const members = await Promise.all([1, 2, 3].map(() => fundedSigner(env)));
  const { multisig } = await createV4Multisig(env, {
    members: members.map((member) => ({ key: member.address, mask: ALL_PERMISSIONS })),
    threshold: 2,
  });
  const vault = await v4VaultPda(multisig, 0);
  env.svm.airdrop(vault, lamports(50n * SOL));
  const settings = await successorSettingsPda('v4', multisig);
  const destination = await smartAccountPda(settings, 0);
  const source: Source = { lineage: 'v4', multisig, index: 0 };
  const run = (...instructions: readonly Instruction[]) => runV4(env, multisig, 0, instructions, members);
  const result = { env, members, multisig, vault, settings, destination, source, run };
  if (options.created ?? true) {
    const created = await run(await createSmartAccountFrom(env, { ...source, maxCreationFee: options.fee ?? 0n }));
    assert.ok(created.ok, created.ok ? '' : created.logs.join('\n'));
  }
  return result;
}

const ok = <T extends { ok: boolean; logs: readonly string[] }>(sent: T) => {
  assert.ok(sent.ok, `transaction failed:\n${sent.logs.join('\n')}`);
  return sent;
};

describe('create_smart_account_from_v4', () => {
  it('creates the successor with the v4 governance and pays the creation fee', async () => {
    const w = await world({ fee: SOL / 2n, created: false });
    const treasuryBefore = balance(w.env.svm, w.env.treasury);

    const sent = ok(await w.run(await createSmartAccountFrom(w.env, { ...w.source, maxCreationFee: SOL, memo: 'move' })));

    const settings = decodeSettings(accountData(w.env.svm, w.settings)!);
    assert.equal(settings.threshold, 2);
    assert.equal(settings.timeLock, 0);
    assert.equal(settings.settingsAuthority, '11111111111111111111111111111111');
    assert.deepEqual(settings.signers.map((s) => s.key).sort(), w.members.map((member) => member.address).sort());
    assert.ok(settings.signers.every((s) => s.mask === ALL_PERMISSIONS));
    assert.equal(balance(w.env.svm, w.env.treasury) - treasuryBefore, SOL / 2n);

    const createFrom = migrationEvents(sent).find((event) => event.type === 'CreateFrom');
    assert.ok(createFrom && createFrom.type === 'CreateFrom');
    assert.equal(createFrom.settings, w.settings);
    assert.equal(createFrom.sourceMultisig, w.multisig);
    assert.deepEqual(createFrom.source, { lineage: 'v4', index: 0 });
    assert.equal(createFrom.sourceVault, w.vault);
    assert.equal(createFrom.creationFee, SOL / 2n);
    assert.equal(createFrom.memo, 'move');
  });

  it('fails when the creation fee is above the maximum', async () => {
    const w = await world({ fee: SOL, created: false });
    assertFails(await w.run(await createSmartAccountFrom(w.env, { ...w.source, maxCreationFee: SOL - 1n })), 'MigrationCreationFeeTooHigh');
  });

  it('creates the successor only once', async () => {
    const w = await world();
    const again = await w.run(await createSmartAccountFrom(w.env, { ...w.source, maxCreationFee: 0n }));
    assert.equal(again.ok, false);
  });

  it('maps a v4 vault config authority to the smart account with the same index', async () => {
    const env = await setup();
    const members = await Promise.all([1, 2].map(() => fundedSigner(env)));
    const createKey = await generateKeyPairSigner();
    const { v4MultisigPda } = await import('./support/v4.ts');
    const multisigAddress = await v4MultisigPda(createKey.address);
    const configAuthority = await v4VaultPda(multisigAddress, 0);
    const { multisig } = await createV4Multisig(env, {
      members: members.map((member) => ({ key: member.address, mask: ALL_PERMISSIONS })),
      threshold: 1,
      configAuthority,
      createKey,
    });
    env.svm.airdrop(configAuthority, lamports(10n * SOL));
    const source: Source = { lineage: 'v4', multisig, index: 0 };

    const wrongHint = await runV4(env, multisig, 0, [await createSmartAccountFrom(env, { ...source, configAuthorityVault: 1, maxCreationFee: 0n })], members);
    assertFails(wrongHint, 'MigrationInvalidVaultHint');

    ok(await runV4(env, multisig, 0, [await createSmartAccountFrom(env, { ...source, configAuthorityVault: 0, maxCreationFee: 0n })], members));
    const settings = await successorSettingsPda('v4', multisig);
    assert.equal(decodeSettings(accountData(env.svm, settings)!).settingsAuthority, await smartAccountPda(settings, 0));

    // Every later call must give the same hint, or the mirror check fails.
    const noHint = await runV4(env, multisig, 0, [await migrateSol(source)], members);
    assertFails(noHint, 'MigrationGovernanceMismatch');
    ok(await runV4(env, multisig, 0, [await migrateSol({ ...source, configAuthorityVault: 0 })], members));
  });
});

describe('migrate_v4_sol', () => {
  it('moves the vault SOL minus `keep`, then skips an empty vault', async () => {
    const w = await world();
    const keep = w.env.svm.minimumBalanceForRentExemption(0n);
    const before = balance(w.env.svm, w.vault);

    const sent = ok(await w.run(await migrateSol({ ...w.source, keep })));

    assert.equal(balance(w.env.svm, w.vault), keep);
    assert.equal(balance(w.env.svm, w.destination), before - keep);
    const event = migrationEvent(sent);
    assert.equal(event.scope, 'Sol');
    assert.equal(event.smartAccount, w.destination);
    assert.equal(event.accountIndex, 0);
    assert.deepEqual(event.outcomes, [{ kind: 'Sol', account: w.vault, result: { moved: before - keep, closed: false } }]);

    const again = ok(await w.run(await migrateSol({ ...w.source, keep })));
    assert.deepEqual(migrationEvent(again).outcomes[0]?.result, { skipped: 'Empty' });
  });

  it('fails for a `keep` below the rent minimum', async () => {
    const w = await world();
    assertFails(await w.run(await migrateSol({ ...w.source, keep: 1n })), 'MigrationInvalidAmount');
  });
});

describe('migrate_v4_tokens', () => {
  it('moves Token and Token-2022 balances to the successor ATAs', async () => {
    const w = await world();
    const mint = await plantMint(w.env);
    const account = await plantTokenAccount(w.env, { mint, owner: w.vault, amount: 500n });
    const mint22 = await plantMint(w.env, { tokenProgram: TOKEN_2022_PROGRAM, decimals: 9 });
    const account22 = await plantTokenAccount(w.env, { mint: mint22, owner: w.vault, amount: 700n, tokenProgram: TOKEN_2022_PROGRAM });
    const destination = await ataPda(w.destination, mint);
    const destination22 = await ataPda(w.destination, mint22, TOKEN_2022_PROGRAM);

    const sent = ok(await w.run(await migrateTokens({ ...w.source, closeSource: true, items: [{ account, mint, destination }] })));
    const sent22 = ok(
      await w.run(
        await migrateTokens({ ...w.source, tokenProgram: TOKEN_2022_PROGRAM, items: [{ account: account22, mint: mint22, destination: destination22 }] }),
      ),
    );

    assert.equal(readTokenAccount(w.env, destination)?.amount, 500n);
    assert.equal(readTokenAccount(w.env, destination)?.owner, w.destination);
    assert.equal(accountData(w.env.svm, account), null, 'the closed source is gone');
    assert.equal(readTokenAccount(w.env, destination22)?.amount, 700n);
    assert.equal(readTokenAccount(w.env, account22)?.amount, 0n);
    assert.deepEqual(migrationEvent(sent).outcomes, [{ kind: 'Token', account, result: { moved: 500n, closed: true } }]);
    assert.deepEqual(migrationEvent(sent22).outcomes, [{ kind: 'Token', account: account22, result: { moved: 700n, closed: false } }]);
  });

  it('skips empty, frozen, missing and unsupported Token-2022 tokens', async () => {
    const w = await world();
    const program = TOKEN_2022_PROGRAM;
    const plain = await plantMint(w.env, { tokenProgram: program });
    const hooked = await plantMint(w.env, { tokenProgram: program, extensions: [ext.transferHook(null, STAKE_PROGRAM)] });
    const soulbound = await plantMint(w.env, { tokenProgram: program, extensions: [ext.nonTransferable()] });
    const paused = await plantMint(w.env, { tokenProgram: program, extensions: [ext.pausable(null, true)] });
    const frozenMint = await plantMint(w.env, { tokenProgram: program });
    const item = async (mint: Address, account: Address) => ({ account, mint, destination: await ataPda(w.destination, mint, program) });
    const items = [
      await item(plain, await plantTokenAccount(w.env, { mint: plain, owner: w.vault, amount: 0n, tokenProgram: program })),
      await item(frozenMint, await plantTokenAccount(w.env, { mint: frozenMint, owner: w.vault, amount: 5n, tokenProgram: program, frozen: true })),
      await item(plain, (await generateKeyPairSigner()).address),
      await item(hooked, await plantTokenAccount(w.env, { mint: hooked, owner: w.vault, amount: 5n, tokenProgram: program })),
      await item(soulbound, await plantTokenAccount(w.env, { mint: soulbound, owner: w.vault, amount: 5n, tokenProgram: program })),
      await item(paused, await plantTokenAccount(w.env, { mint: paused, owner: w.vault, amount: 5n, tokenProgram: program })),
    ];

    const sent = ok(await w.run(await migrateTokens({ ...w.source, tokenProgram: program, items })));

    assert.deepEqual(
      migrationEvent(sent).outcomes.map((outcome) => outcome.result),
      ['Empty', 'Frozen', 'Missing', 'Unsupported', 'Unsupported', 'Unsupported'].map((skipped) => ({ skipped })),
    );
  });

  it('fails for a partial item, a wrong destination or a foreign token program', async () => {
    const w = await world();
    const mint = await plantMint(w.env);
    const account = await plantTokenAccount(w.env, { mint, owner: w.vault, amount: 1n });
    const destination = await ataPda(w.destination, mint);
    const ix = await migrateTokens({ ...w.source, items: [{ account, mint, destination }] });
    const partial = { ...ix, accounts: (ix.accounts ?? []).slice(0, -1) };
    assertFails(await w.run(partial), 'MigrationInvalidAssetAccounts');

    const elsewhere = await ataPda(w.vault, mint);
    assertFails(await w.run(await migrateTokens({ ...w.source, items: [{ account, mint, destination: elsewhere }] })), 'MigrationInvalidAssetAccounts');

    assertFails(
      await w.run(await migrateTokens({ ...w.source, tokenProgram: STAKE_PROGRAM, items: [{ account, mint, destination }] })),
      'InvalidAccount',
    );
  });
});

describe('migrate_v4_token_authorities', () => {
  it('moves Token mint, freeze and owner authorities', async () => {
    const w = await world();
    const stranger = (await generateKeyPairSigner()).address;
    const mint = await plantMint(w.env, { mintAuthority: w.vault, freezeAuthority: w.vault });
    const foreign = await plantMint(w.env, { mintAuthority: stranger });
    const loose = await plantTokenAccount(w.env, { mint, owner: w.vault, amount: 3n, associated: false });
    const associated = await plantTokenAccount(w.env, { mint, owner: w.vault, amount: 3n });

    const sent = ok(
      await w.run(
        await migrateTokenAuthorities({
          ...w.source,
          items: [
            { account: mint, kind: 'MintTokens' },
            { account: mint, kind: 'FreezeAccount' },
            { account: loose, kind: 'AccountOwner' },
            { account: associated, kind: 'AccountOwner' },
            { account: foreign, kind: 'MintTokens' },
          ],
        }),
      ),
    );

    assert.equal(readMintAuthority(w.env, mint, 0), w.destination);
    assert.equal(readMintAuthority(w.env, mint, 46), w.destination);
    assert.equal(readTokenAccount(w.env, loose)?.owner, w.destination);
    assert.equal(readTokenAccount(w.env, associated)?.owner, w.vault);
    assert.equal(readMintAuthority(w.env, foreign, 0), stranger);
    assert.deepEqual(
      migrationEvent(sent).outcomes.map((outcome) => [outcome.kind, outcome.result]),
      [
        ['TokenAuthority:MintTokens', { moved: 0n, closed: false }],
        ['TokenAuthority:FreezeAccount', { moved: 0n, closed: false }],
        ['TokenAuthority:AccountOwner', { moved: 0n, closed: false }],
        ['TokenAuthority:AccountOwner', { skipped: 'Unsupported' }],
        ['TokenAuthority:MintTokens', { skipped: 'NotAuthority' }],
      ],
    );
  });

  it('moves Token-2022 extension authorities and the metadata update authority', async () => {
    const w = await world();
    const v = w.vault;
    const mint = await plantMint(w.env, {
      tokenProgram: TOKEN_2022_PROGRAM,
      mintAuthority: v,
      extensions: [
        ext.transferFeeConfig(v, v),
        ext.mintCloseAuthority(v),
        ext.permanentDelegate(v),
        (self) => ext.metadataPointer(v, self),
        ext.pausable(v),
        (self) => ext.tokenMetadata(v, self),
      ],
    });
    const kinds = ['TransferFeeConfig', 'WithheldWithdraw', 'CloseMint', 'PermanentDelegate', 'MetadataPointer', 'Pause', 'MetadataUpdate', 'GroupPointer'] as const;

    const sent = ok(
      await w.run(
        await migrateTokenAuthorities({ ...w.source, tokenProgram: TOKEN_2022_PROGRAM, items: kinds.map((kind) => ({ account: mint, kind })) }),
      ),
    );

    const d = w.destination;
    assert.equal(readExtensionKey(w.env, mint, 1, 0), d);
    assert.equal(readExtensionKey(w.env, mint, 1, 32), d);
    assert.equal(readExtensionKey(w.env, mint, 3), d);
    assert.equal(readExtensionKey(w.env, mint, 12), d);
    assert.equal(readExtensionKey(w.env, mint, 18), d);
    assert.equal(readExtensionKey(w.env, mint, 26), d);
    assert.equal(readExtensionKey(w.env, mint, 19), d);
    assert.equal(readMintAuthority(w.env, mint, 0), v, 'MintTokens was not asked for');
    const results = migrationEvent(sent).outcomes.map((outcome) => outcome.result);
    assert.deepEqual(results.slice(0, 7), Array.from({ length: 7 }, () => ({ moved: 0n, closed: false })));
    assert.deepEqual(results[7], { skipped: 'Missing' });
  });
});

describe('migrate_v4_stakes', () => {
  it('moves the staker, withdrawer and custodian roles that the vault holds', async () => {
    const w = await world();
    const other = (await generateKeyPairSigner()).address;
    const plain = await plantStake(w.env, { staker: w.vault, withdrawer: w.vault });
    const custodied = await plantStake(w.env, { staker: w.vault, withdrawer: w.vault, custodian: w.vault });
    const locked = await plantStake(w.env, { staker: w.vault, withdrawer: w.vault, custodian: other, lockupUnixTimestamp: 1_000n });
    const missing = (await generateKeyPairSigner()).address;

    const sent = ok(await w.run(await migrateStakes({ ...w.source, items: [plain, custodied, locked, missing] })));

    const d = w.destination;
    assert.deepEqual(readStake(w.env, plain), { staker: d, withdrawer: d, custodian: '11111111111111111111111111111111' });
    assert.deepEqual(readStake(w.env, custodied), { staker: d, withdrawer: d, custodian: d });
    assert.deepEqual(readStake(w.env, locked), { staker: d, withdrawer: w.vault, custodian: other });
    const moved = { moved: 0n, closed: false };
    assert.deepEqual(
      migrationEvent(sent).outcomes.map((outcome) => outcome.result),
      [
        moved, moved, { skipped: 'NotAuthority' },
        moved, moved, moved,
        moved, { skipped: 'Locked' }, { skipped: 'NotAuthority' },
        { skipped: 'Missing' }, { skipped: 'Missing' }, { skipped: 'Missing' },
      ],
    );
  });
});

describe('migrate_v4_vote_accounts', () => {
  it('moves the vote withdrawer', async () => {
    const w = await world();
    const vote = await createVoteAccount(w.env, w.vault);
    const foreign = await createVoteAccount(w.env, (await generateKeyPairSigner()).address);

    const sent = ok(await w.run(await migrateVoteAccounts({ ...w.source, items: [vote, foreign] })));

    assert.equal(readVoteWithdrawer(w.env, vote), w.destination);
    assert.deepEqual(
      migrationEvent(sent).outcomes.map((outcome) => outcome.result),
      [{ moved: 0n, closed: false }, { skipped: 'NotAuthority' }],
    );
  });
});

describe('migrate_v4_programs', () => {
  it('moves the upgrade authority of loader-v3 programs', async () => {
    const w = await world();
    const owned = await plantProgramData(w.env, w.vault);
    const frozen = await plantProgramData(w.env, null);

    const sent = ok(await w.run(await migratePrograms({ ...w.source, items: [owned, frozen] })));

    assert.equal(readUpgradeAuthority(w.env, owned), w.destination);
    assert.equal(readUpgradeAuthority(w.env, frozen), null);
    assert.deepEqual(
      migrationEvent(sent).outcomes.map((outcome) => outcome.result),
      [{ moved: 0n, closed: false }, { skipped: 'NotAuthority' }],
    );
  });
});

describe('v4 migration guards', () => {
  it('fails before the successor exists', async () => {
    const w = await world({ created: false });
    assertFails(await w.run(await migrateSol(w.source)), 'AccountNotInitialized');
  });

  it('fails when the source vault did not sign', async () => {
    const w = await world();
    const ix = await migrateSol(w.source);
    const unsigned = {
      ...ix,
      accounts: (ix.accounts ?? []).map((account) =>
        account.address === w.vault ? { address: account.address, role: AccountRole.WRITABLE } : account,
      ),
    };
    assertFails(await send(w.env, [unsigned]), 'AccountNotSigner');
  });

  it('fails when the signing vault is not the vault of the index', async () => {
    const w = await world();
    const vault1 = await v4VaultPda(w.multisig, 1);
    w.env.svm.airdrop(vault1, lamports(SOL));
    const ix = await migrateSol(w.source);
    const swapped = {
      ...ix,
      accounts: (ix.accounts ?? []).map((account) => (account.address === w.vault ? { ...account, address: vault1 } : account)),
    };
    assertFails(await runV4(w.env, w.multisig, 1, [swapped], w.members), 'ConstraintSeeds');
  });

  it('fails after the v4 members change', async () => {
    const w = await world();
    const newcomer = await generateKeyPairSigner();
    await v4AddMember(w.env, w.multisig, { key: newcomer.address, mask: ALL_PERMISSIONS }, w.members);
    assertFails(await w.run(await migrateSol(w.source)), 'MigrationGovernanceMismatch');
  });

});
