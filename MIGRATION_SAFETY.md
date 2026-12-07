# Safety Argument: the v4 and v3 Migration to Smart Accounts

Status: **draft for review**. Scope: `create_smart_account_from_v4`, `create_smart_account_from_v3`
and the twelve `migrate_v4_*` and `migrate_v3_*` instructions of the Squads Smart Account Program
(`programs/squads_smart_account_program`), and the way they use the frozen Squads v4 and v3
programs and the Solana runtime. The design comes from the Squads v4.5 migration (`~/workspace/v4`,
branch `feat/modernize-v4`). This document adapts its safety argument to smart accounts.

## Contents

1. [What this document proves](#1-what-this-document-proves)
2. [System model](#2-system-model)
3. [Runtime axioms](#3-runtime-axioms)
4. [Trust assumptions](#4-trust-assumptions)
5. [Threat model](#5-threat-model)
6. [Safety properties and proofs](#6-safety-properties-and-proofs)
7. [Code obligations and evidence](#7-code-obligations-and-evidence)
8. [Liveness: what can block, and why a block loses nothing](#8-liveness-what-can-block-and-why-a-block-loses-nothing)
9. [Residual powers, findings and limits](#9-residual-powers-findings-and-limits)
10. [Evidence and open work](#10-evidence-and-open-work)
11. [The v3 lineage](#11-the-v3-lineage)

---

## 1. What this document proves

The main result is **control preservation**:

> When a migrate instruction moves an asset from a v4 vault to its successor smart account, the
> governance that can spend the asset after the move is equal to the governance that could spend
> it before the move. No party gets a power over the asset that it did not have before.

Five properties support this result: lineage (S1), authorization (S2), destination integrity
(S3), governance equality at execution (S4) and class isolation (S6). Section 6 gives each
property with its proof. Section 11 proves the same result for the move from v3.

The proofs assume that the adversary knows everything on chain and every plan (section 5). Thus a
public announcement of a migration gives the adversary nothing that the proofs do not already
assume.

**What "proof" means here.** Each proof is a deduction from three inputs:

1. **Runtime axioms** (section 3): rules that the Solana runtime enforces for every program.
2. **Trust assumptions** (section 4): facts that we cannot prove from the code, for example that
   the v4 program cannot change.
3. **Code obligations** (section 7): local facts about our code, for example "this account has
   these seeds". Each obligation names the code location and the test that checks it.

Unit tests and LiteSVM integration tests with the mainnet v4 and v3 binaries check the
obligations. This port has no machine proof (Kani) and no TLA+ model. Section 10 lists the open
work.

## 2. System model

### 2.1 Programs

| Symbol | Program | Address |
|---|---|---|
| `V` | Squads v4 (frozen) | `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf` |
| `R` | Squads Smart Account Program | `SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG` |
| `E` | External programs that the migrate instructions call | System, Token, Token-2022, Associated Token (ATA), Stake, Vote, BPF Loader Upgradeable |

### 2.2 Addresses

`PDA_P(s)` is the program derived address of seeds `s` under program `P`.

| Symbol | Definition | Meaning |
|---|---|---|
| `M` | `PDA_V("multisig", "multisig", create_key, bump)` | A v4 multisig |
| `vault_i(M)` | `PDA_V("multisig", M, "vault", i, bump)` | v4 vault `i` of `M` |
| `seed(P, X)` | `u128_le(sha256("smart_account_migration_successor" ‖ P ‖ X)[0..16]) OR 2^127` | The successor seed of multisig `X` of program `P` |
| `S(M)` | `PDA_R("smart_account", "settings", seed(V, M) as 16 LE bytes, bump)` | The successor: the `Settings` account of `M` |
| `W_i` | `PDA_R("smart_account", S(M), "smart_account", i, bump)` | Successor smart account `i` |

`create_smart_account` uses the seed `program_config.smart_account_index + 1`. That counter starts
at 0 and only grows by 1 for each new smart account. Every successor seed has bit 127 set, so the
two seed ranges are disjoint (section 6, S1). `create_smart_account_from_*` does not change the
counter.

### 2.3 Governance

The governance of a v4 multisig and of a smart account is the tuple:

```
Gov(M)    = (members with permissions, threshold, time_lock, config_authority)
Gov(S(M)) = (signers with permissions, threshold, time_lock, settings_authority)
```

The permission masks have the same bits in both programs (Initiate, Vote, Execute), and both
programs keep the lists sorted by key. The v4 `config_authority` and the smart account
`settings_authority` have the same powers: when set, only that key changes the configuration.

For the comparison, the config authority of `M` is **mapped**: if it is `vault_j(M)` and the
caller gives the hint `j`, it becomes `W_j`. Otherwise it stays as it is (`migration::map_vault`).
The v4 rent collector is not part of `Gov` (section 9.6).

### 2.4 Control

An authorization path for an asset `x` is a way to debit `x` or to change its authority. For a
v4 vault asset, the paths are:

- a v4 vault transaction or batch that `Gov(M)` approved (threshold, then time lock);
- a v4 spending limit of `M` (bounded by its amount and destinations);
- powers of third parties that exist on `x` itself: a token delegate, a close authority, a mint
  freeze authority, a Token-2022 permanent delegate, a stake lockup custodian.

For a smart account asset, the paths are a transaction that `Gov(S(M))` approved, a spending limit
or a policy of `S(M)`, the settings authority, and the same third-party powers.

`Ctrl_t(x)` is the set of these paths at time `t`.

## 3. Runtime axioms

These rules hold for every program on Solana. The proofs use only these rules for the runtime.

| ID | Axiom |
|---|---|
| **R1** | **PDA signature.** In a CPI, the callee sees an account as a signer only if (a) it was a signer of the calling instruction, or (b) the caller gives seeds `s` and `PDA_caller(s)` is the account. Thus only program `P` can make `PDA_P(s)` a signer, and only in a CPI that `P` itself makes. |
| **R2** | **No key for a PDA.** A PDA is not on the ed25519 curve. No private key exists, so a PDA never signs a transaction at the top level. |
| **R3** | **Ownership.** Only the owner program can change the data of an account or debit its lamports. A System-owned account is debited only by the System program, with the signature of that account. `Allocate` and `Assign` also need that signature. |
| **R4** | **Atomic transactions.** A transaction succeeds completely or has no effect. A failed CPI fails the whole transaction. |
| **R5** | **No reentrancy.** A program can call itself directly. It cannot be entered again through another program (`A -> B -> A` fails). |
| **R6** | **Privilege does not grow.** A callee gets at most the signer and writable flags of its caller, plus the PDA signers of R1(b). |
| **R7** | **Immutable programs.** A loader-v3 program without an upgrade authority cannot change its code. |
| **R8** | **Limits.** CPI depth, a 64-instruction trace, account locks, CPI data (10 KiB) and compute units are limited. If a limit is exceeded, the transaction fails (R4). |
| **R9** | **Hash.** PDAs use SHA-256 of `seeds ‖ program_id ‖ "ProgramDerivedAddress"`. Two different seed byte strings under the same program give two different addresses, unless SHA-256 has a collision. We assume it has none. |
| **R9′** | **Truncated hash.** The successor seed keeps 127 bits of SHA-256. To give a chosen multisig `X` the successor of another multisig, an adversary needs a 127-bit second preimage (about 2^127 work). We assume that this is not possible. A collision between two multisigs that the adversary itself creates (about 2^64 work) gives it nothing: both successors would mirror multisigs that it controls, and the second creation fails. |

## 4. Trust assumptions

| ID | Assumption | How to check it |
|---|---|---|
| **A1** | The runtime enforces R1 to R8. | Solana runtime specification; both validator clients. |
| **A2** | The code at `V` is the v4 source at the `main` branch, and `V` has no upgrade authority. With R7, the behavior of `V` is fixed. | `solana program show SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf` shows no authority. `tests/migration/fixtures/SHA256SUMS` pins the mainnet binary that the tests run. |
| **A3** | The code at `R` is this source (verifiable build). The holder of the `R` upgrade authority does not replace it with harmful code. | Out of scope. It is the same trust as for every upgradeable program. Section 9.8. |
| **A4** | The programs in `E` behave as their specifications say. Their addresses are constants in our code. | `src/migration/mod.rs`; the unit test `associated_token_address_matches_the_known_derivation`. |
| **A5** | The adversary does not control a threshold of `Gov(M)`. If it did, it would already control the v4 vault assets, and the migration would give it nothing new. | — |

## 5. Threat model

The adversary can:

- send any transaction with any keypair that it holds, to any program, at any time;
- send lamports or tokens to any address, including `S(M)`, `W_i`, and the ATAs of `W_i`, before
  or after they exist;
- be a v4 member below the threshold. It can propose any v4 vault transaction or batch, with any
  instruction arguments, including wrong vault hints, wrong items and wrong accounts;
- change the configuration of a multisig or a smart account when it holds the authority for that
  change (a config or settings authority, or a threshold of members);
- see pending proposals and act between approval and execution;
- know every public fact: the source and successor addresses, the vaults, the plan, the pending
  proposals, and the time of the migration. The design has no secret.

The adversary wins if one of these occurs:

- **G1.** It creates `S(M)` with a governance that is not `Gov(M)` (squatting).
- **G2.** It causes a migrate instruction to execute without approval by `Gov(M)`.
- **G3.** It causes an asset of `vault_i(M)` to go to an address other than `W_i` or an ATA of
  `W_i`, or an authority to go to a holder other than `W_i`.
- **G4.** It causes an asset to move while `Gov(S(M)) ≠ Gov(M)`.
- **G5.** A migrate instruction for one asset class changes an asset of another class.

### 5.1 A public announcement

When a team announces a migration, the adversary learns the source multisig, its successor
address and the time of the move. The model above already gives the adversary all of these facts,
so the properties of section 6 hold without change:

| What the adversary can try after the announcement | Why it fails |
|---|---|
| Create the successor first, with its own signers | S1: only `create_smart_account_from_v4`, signed by a vault of `M`, creates `S(M)`. |
| Call a migrate instruction itself | S2: it needs a signature of `vault_i(M)`, which only `V` gives after the approvals of `Gov(M)`. |
| Redirect an asset with chosen accounts or arguments | S3: the program calculates every destination. |
| Change the successor governance, then wait for the move | S4: every move checks equality at execution. |
| Pre-fund the successor or its ATAs, or freeze a token account | Section 8.3: no loss; the freeze authority is a power that it already had. |

What remains is outside the program: members who approve a harmful proposal (for example a fake
"migration" proposal). That risk is the same before and after the announcement. With A5, the
migration is as secure as the source multisig.

## 6. Safety properties and proofs

### S1. Lineage: only the v4 multisig can create its successor

> The account `S(M)` exists only if `create_smart_account_from_v4` executed with a signature of
> `vault_i(M)` for some `i`. At creation, `Gov(S(M)) = Gov(M)` (with the hint mapped), and
> `S(M)` has no transactions, no spending limits and no policies.

**Proof.**

1. `S(M)` is owned by `R` after creation. By R3, only `R` can write a `Settings` there. `R`
   creates a `Settings` PDA in two places only (O1): `create_smart_account` and
   `create_smart_account_from_v4` / `_v3`. Both create the account with the System program, so a
   second creation at the same address fails: the System program refuses an account in use.
2. **Case `create_smart_account`.** Its seed is `program_config.smart_account_index + 1`. The
   counter is set to 0 when the program config is created, and only
   `increment_smart_account_index` changes it, by 1 for each smart account. To reach `2^127`,
   `2^127` smart accounts must exist first. Every successor seed is at least `2^127`. Thus the two
   seed ranges are disjoint, and by R9 `create_smart_account` never creates `S(M)`.
3. **Case `create_smart_account_from_v4`.** It requires (O2):
   - `source_multisig` is owned by `V` and decodes as a v4 `Multisig` (owner and discriminator);
   - `source_vault` is `vault_i(source_multisig)` under `V` (seeds with `seeds::program = V`),
     and it signs;
   - the new account is `PDA_R("smart_account", "settings", seed(V, source_multisig))`.

   By R9 and R9′, `S(M)` comes from this instruction only with `source_multisig = M`, signed by
   `vault_i(M)`. By S2, `Gov(M)` approved it.
4. **The configuration.** `migration::mirror_v4` reads `M` when the instruction executes. It
   copies the members, permissions, threshold and time lock, and the config authority as the
   settings authority. It maps a hinted vault only if the hint names the real value, else
   `MigrationInvalidVaultHint` (6128). `transaction_index = 0`, `stale_transaction_index = 0`,
   `policy_seed = Some(0)`, `account_utilization = 0`. Thus `S(M)` has no proposals, no spending
   limits and no policies. `Settings::invariant` runs before the account is written.
5. **Pre-funding does not block creation.** Anybody can send lamports to `S(M)`.
   `utils::create_account` then uses transfer, `Allocate` and `Assign`, which `R` signs as `S(M)`
   (R1). Nobody else can allocate or assign `S(M)` (R3: that needs the signature of `S(M)`). ∎

**Defeats G1.** Unit tests: `successor_seed_has_the_top_bit_and_depends_on_the_lineage_and_the_source`,
`successor_pda_is_the_settings_pda_of_the_successor_seed`. Integration tests: "creates the successor
with the v4 governance and pays the creation fee", "creates the successor only once".

### S2. Authorization: every step is a v4 consensus action

> Each execution of `create_smart_account_from_v4` or of a `migrate_v4_*` instruction for `M` is
> part of a v4 vault transaction or batch of `M` that `Gov(M)` approved, after the time lock.

**Proof.**

1. Every such instruction requires `source_vault = vault_i(M)` under `V`, as a signer (O2: the
   shared `MigrationAccountsV4`, and the accounts of `create_smart_account_from_v4`).
2. By R2, `vault_i(M)` cannot sign at the top level. By R1, only `V` can make it a signer. `V`
   signs as a vault only in `execute_message` (vault transactions and batch entries, L2) and in
   `spending_limit_use` (L3) (O7).
3. **L3** calls only the System program or Token/Token-2022, with a fixed list of accounts. The
   list does not contain `R`. Thus L3 cannot reach `R`.
4. **L2** executes only in `vault_transaction_execute` and `batch_execute_transaction` of `V`.
   These require the proposal status `Approved` (the threshold of `Gov(M)` voted), the time lock
   after approval, and a member with the `Execute` permission.
5. **Note.** An approved message can give the vault signer to another program `X`, and `X` can
   call `R`. Then `Gov(M)` approved a transaction that gives `X` full control of the vault. `X`
   could move the assets directly, so the path through `R` adds no power. ∎

**Defeats G2.** Integration test "fails when the source vault did not sign" (3010,
`AccountNotSigner`).

### S3. Destination integrity: assets go only to the successor smart account

> Every lamport, token and authority that a migrate instruction moves goes to `W_i` or to the
> ATA of `W_i`, where `i` is the index of the signing v4 vault. The move cannot debit `W_i`.

**Proof.**

1. No migrate instruction has a destination argument (O3).
2. `vault_index` is an argument, but the seeds of `source_vault` include it (O2). A signature of
   `vault_i(M)` with `vault_index = j ≠ i` fails the seeds check (2006). Thus the index of the
   destination equals the index of the signer.
3. `settings` must be `PDA_R("smart_account", "settings", seed(V, source_multisig))`, an
   initialized `Settings` owned by `R` (Anchor `Account<Settings>`: owner and discriminator).
   `smart_account` must be `PDA_R("smart_account", settings, "smart_account", vault_index)`. Thus
   `settings = S(M)` and `smart_account = W_i` (O2).
4. Each CPI uses `W_i` as the receiver (O3):

   | Instruction | CPI | Receiver |
   |---|---|---|
   | `migrate_v4_sol` | System `Transfer` | `to = W_i` |
   | `migrate_v4_tokens` | ATA `CreateIdempotent`, `TransferChecked`, `CloseAccount` | the program checks `destination = ATA(W_i, mint, token_program)`; the ATA owner is `W_i`; close sends lamports to `W_i` |
   | `migrate_v4_token_authorities` | Token `SetAuthority`; metadata `UpdateAuthority` | new authority `= W_i` |
   | `migrate_v4_stakes` | Stake `Authorize` (staker, withdrawer); Stake `SetLockup` (custodian) | new authority or custodian `= W_i` |
   | `migrate_v4_vote_accounts` | Vote `Authorize` (withdrawer) | new authority `= W_i` |
   | `migrate_v4_programs` | Loader-v3 `SetAuthority` | new authority `= W_i` |

5. The new authority does not sign, so the instructions use the unchecked forms. This is safe
   because the program calculates the new authority (step 4), not the caller.
6. **`W_i` is not debited.** The migrate instructions never sign as `W_i` (O4). `W_i` is a
   System-owned PDA. By R1 and R3, no lamports leave it, and no token or authority that it
   holds changes. The ATA payer is `vault_i(M)`. ∎

**Defeats G3.** Integration tests: "fails when the signing vault is not the vault of the index"
(2006); "fails for a partial item, a wrong destination or a foreign token program" (6129, 6015);
each class test reads the chain state after the move.

### S4. Governance equality at execution

> Each migrate instruction moves an asset only when `Gov(S(M)) = Gov(M)` at that time.

**Proof.**

1. Before any CPI, `MigrationAccountsV4::begin` decodes `M` (owner `V`, discriminator) and calls
   `mirror_v4` and `check_mirrored` (O5). It compares the signers (keys and permissions), the
   threshold, the time lock, and the mapped config authority with the settings authority. Both
   programs keep the lists sorted by key, so the vectors compare directly. A difference fails with
   `MigrationGovernanceMismatch` (6127).
2. The check and the moves are in one instruction. The accounts `M` and `S(M)` are read-only in
   the instruction, and no CPI receives them as writable. The only CPI that receives `S(M)` is the
   event log (`log_event` of `R`, read-only, a no-op). By R3 and R5, nothing changes them between
   the check and the moves.
3. By R4, a failed check undoes the whole transaction. ∎

**Defeats G4.** Why the check is necessary: after creation, either governance can change on its
own (a config or settings authority, a config or settings transaction, a settings change policy).
An approved v4 batch can execute much later. Without the check, this attack works: create the
successor, change the successor to the adversary, then execute the approved batch. Unit test
`v4_mirrored_settings_pass_the_check_and_every_drift_fails_it`; integration test "fails after the
v4 members change" (6127).

**The vault hint.** The hint `config_authority_vault_index` is an argument, but it cannot weaken
the check. `map_vault` accepts a hint only if `vault_j(M)` is the real v4 config authority. With
the hint, the successor must have `W_j`. Without it, the successor must have `vault_j(M)`. At
time `t`, `Gov(M)` controls both, and the check compares the full tuple. Every call must give the
hint that the creation used. Integration test "maps a v4 vault config authority to the smart
account with the same index".

### S5. Control preservation (main result)

> For an asset `x` that a migrate instruction moves at time `t`:
> `Ctrl_{t+}(x)` gives no power to a party that did not have it in `Ctrl_t(x)`.

**Proof.** We compare each path of section 2.4 before and after the move.

| Path | Before the move | After the move | Reason |
|---|---|---|---|
| Multisig approval | `Gov(M)` approves a v4 vault transaction | `Gov(S(M))` approves a smart account transaction | S3: `x` is at `W_i`. S4: `Gov(S(M)) = Gov(M)` at `t`. S1: `S(M)` came only from `M`. |
| Spending limits and policies | Spending limits of `M` | Spending limits and policies of `S(M)` | The creation copies none (S1 step 4). One exists on `S(M)` only if `Gov(S(M))` or the settings authority created it. Section 9.5. |
| Config authority | `config_authority(M)` | `settings_authority(S(M))` | Part of `Gov`. Equal at `t` (S4). |
| Third-party powers on `x` | delegate, close authority, freeze authority, permanent delegate, lockup custodian | the same, or less | Tokens move to the ATA of `W_i`. It has none of the delegate or close powers of the source. `SetAuthority(AccountOwner)` clears the delegate and keeps the close authority (section 9.4). Mint-level powers (freeze, permanent delegate) existed before. A lockup custodian that `vault_i(M)` held moves to `W_i` (section 9.2). |

Each row keeps a power or removes it. No row adds a power for a new party, if the precondition of
section 9.5 holds. After `t`, the two governances can change on their own: `x` then follows
`Gov(S(M))`, which the members of `M` at time `t` controlled. ∎

### S6. Class isolation and least privilege

> A migrate instruction calls only the programs of its class, gives the signer of `vault_i(M)`
> only to those programs, and changes only the items in its accounts.

**Proof.**

1. Each instruction fixes the address of every program that it calls (O6):

   | Instruction | Programs it can call |
   |---|---|
   | `migrate_v4_sol` | System (`Program<System>`) |
   | `migrate_v4_tokens` | One token program (Token or Token-2022, `is_token_program`), ATA (`address =`), System |
   | `migrate_v4_token_authorities` | One token program (Token or Token-2022, `is_token_program`) |
   | `migrate_v4_stakes` | Stake (`address =`), with the Clock sysvar (`address =`) |
   | `migrate_v4_vote_accounts` | Vote (`address =`), with the Clock sysvar (`address =`) |
   | `migrate_v4_programs` | BPF Loader Upgradeable (`address =`) |

   All instructions also call `R` itself for the event (`log_event`). `R` signs that CPI only as
   `S(M)`, never as `vault_i(M)` or `W_i`, and `log_event` does nothing but accept the data.
2. The program checks each item before it acts: the owner program, the layout, and that
   `vault_i(M)` holds the authority now. An item that does not pass is skipped (section 8.2). A
   wrong account count fails with `MigrationInvalidAssetAccounts` (6129). A program that is not
   Token or Token-2022 in the token slot fails with `InvalidAccount` (6015). More than 64 items
   fail with `InvalidInstructionArgs` (6041).
3. Thus an item of one class cannot reach a program of another class. A wrong or harmful item in
   a proposal can only be skipped or fail the entry. ∎

**Defeats G5.**

### S7. Conservation

> A migrate instruction changes no balance other than these: `vault_i(M)` decreases;
> `W_i` and the ATAs of `W_i` increase by the same value; `vault_i(M)` pays the rent of new ATAs.
> `create_smart_account_from_v4` also pays the rent of `S(M)` and the creation fee to the treasury
> of the program config, at most the `max_creation_fee` that the members approved.

**Proof.**

- SOL: one System transfer of `balance − keep` from `vault_i(M)` to `W_i`. `keep` must be 0 or
  at least the rent minimum (6130). An empty `W_i` gets at least the rent minimum, or the move is
  skipped as `Empty`.
- Tokens: the amount is the balance that the program reads at execution. `TransferChecked` uses
  the decimals of the mint. A Token-2022 transfer fee stays withheld in the destination ATA,
  where the withdraw-withheld authority of the mint can collect it. That power existed before
  the move.
- Close: only if `close_source` is set, the balance is 0 after the transfer, no fees are
  withheld, the confidential balances are empty, and `vault_i(M)` can close the account. The rent
  goes to `W_i`.
- By R4, a failure in any CPI undoes all the moves of the entry. ∎

**The creation fee.** It is the only value that leaves to a third party. The members approve its
cap, and a larger fee fails before any transfer (section 9.1).

## 7. Code obligations and evidence

Paths are relative to `programs/squads_smart_account_program/`. Unit tests are in
`src/migration/tests.rs`. Integration tests are in `tests/migration/test/` (LiteSVM, mainnet v4,
v3 and Token-2022 binaries).

| ID | Obligation | Code | Evidence |
|---|---|---|---|
| **O1** | `R` creates a `Settings` PDA only in `create_smart_account` (counter seed below `2^127`) and `create_smart_account_from_v4` / `_v3` (seed at or above `2^127`). | `src/instructions/smart_account_create.rs`, `src/instructions/migrate/create_from.rs`, `src/state/program_config.rs` (`increment_smart_account_index`) | Review: the only `Settings` creation sites. Unit tests of the successor seed. Integration test "creates the successor only once". |
| **O2** | Every migration instruction requires: `source_multisig` owned by `V`; `source_vault` = v4 vault PDA (`seeds::program = V`) and a signer; `settings` = the successor PDA, an initialized `Settings`; `smart_account` = the successor smart account with the same index. | `src/instructions/migrate/common.rs` (`MigrationAccountsV4`), `create_from.rs` | Integration tests: 3010 for a call that v4 did not sign, 2006 for a wrong vault index, 3012 before the successor exists. |
| **O3** | No migrate instruction has a destination argument. Every receiver or new authority is `W_i` or `ATA(W_i)`, and the program checks the ATA address. | `src/instructions/migrate/{sol,tokens,token_authorities,stakes,vote_accounts,programs}.rs` | Integration tests read the chain state after each class: balances at `ATA(W_i)`, authorities equal to `W_i`. |
| **O4** | The migrate instructions never sign as `W_i` or as `vault_i(M)`. `R` signs only as `S(M)`, for the event log. | Same files: `invoke` and `CpiContext::new`; `src/events/mod.rs` (`invoke_signed` with the settings seeds) | Review: no `invoke_signed` or `new_with_signer` in `src/instructions/migrate/` or `src/migration/`. |
| **O5** | `check_mirrored` runs before any CPI, on `M` decoded with the owner and discriminator checks. | `common.rs` (`begin`), `src/migration/mod.rs` | Unit tests `v4_mirror_copies_the_governance_and_maps_a_hinted_config_authority`, `v4_mirrored_settings_pass_the_check_and_every_drift_fails_it`, `v4_config_authority_vault_needs_the_same_hint_at_every_call`; integration test "fails after the v4 members change" (6127). |
| **O6** | Each instruction fixes its program addresses. | `#[account(address = ...)]`, `Program<System>`, `is_token_program` in each module | Integration test: a foreign token program fails (6015). |
| **O7** | `V` signs as a PDA only at account creation (System callee), in `execute_message` (vault and ephemeral signers) and in `spending_limit_use` (vault; System or Token callee; fixed accounts). | v4 source on `main` | Review of the v4 source (all `invoke_signed` and `new_with_signer` sites). A2 links the source to the deployed binary. |
| **O8** | v4 executes a vault message only for an `Approved` proposal after the time lock, by a member with `Execute`. | v4 `vault_transaction_execute.rs`, `batch_execute_transaction.rs` | v4 audits; the mainnet binary in the integration tests. |
| **O9** | Items are read before each change: owner program, layout, current holder. | `src/migration/token.rs`, `src/migration/accounts.rs`, `token_authorities.rs` (`current`) | Unit tests of each reader (stake, vote, `ProgramData`, Token and Token-2022 layouts, every authority kind, any bytes); integration tests for each skip reason and for Token-2022 extension and metadata authorities. |

## 8. Liveness: what can block, and why a block loses nothing

Safety says that nothing bad occurs. Liveness says that the move can finish. The design gives up
liveness in some cases, never safety.

### 8.1 Causes of a failed batch entry

| Cause | Effect | Recovery |
|---|---|---|
| The governances differ (S4) | Every migrate entry fails with 6127 | Make the two equal; execute again |
| Too many CPIs (64-instruction trace) | The entry fails | Re-propose with smaller entries |
| Not enough SOL for new ATAs | The entry fails | Fund `vault_i(M)`; execute again |
| The event is larger than the CPI data limit | The entry fails | Use a shorter memo or fewer items (section 9.10) |
| Compute limit, account locks | The entry fails | Smaller entries |

By R4, a failed entry changes nothing. A v4 batch executes its entries in order, so a failed
entry blocks the entries after it. The members cancel the proposal and propose the remaining
assets again. Assets that moved stay at `W_i`.

### 8.2 Skips

An item with nothing to move is skipped, and the entry continues: `Empty`, `Missing`,
`NotAuthority`, `Frozen`, `Locked`, `Unsupported`. Thus the adversary cannot block a batch with
one item. For example, it cannot block a batch by closing an empty token account that it
controls, or by moving an authority first. The `MigrationEvent` records each skip.

### 8.3 Griefing that the adversary can do

| Action | Result |
|---|---|
| Send lamports to `S(M)` before creation | No effect (S1 step 5) |
| Send lamports to `ATA(W_i)` before the move | The ATA program uses more CPIs. Keep entries small enough for the worst case. |
| Send tokens or dust to `vault_i(M)` | New assets for a later proposal. They do not affect approved entries. |
| Freeze a token account (the mint freeze authority) | The item is skipped (`Frozen`). That power existed before (S5). |

## 9. Residual powers, findings and limits

### 9.1 The creation fee is read at execution

`create_smart_account_from_*` reads `program_config.smart_account_creation_fee` when it executes.
The holder of the program config authority can change the fee. Without a limit, the fee could
rise between approval and execution and take the SOL of `vault_i(M)`.

**Fix.** The arguments have `max_creation_fee`. The members approve it with the instruction. A
larger fee at execution fails with `MigrationCreationFeeTooHigh` (6131), before any transfer.
Integration test "fails when the creation fee is above the maximum".

**Note on `create_smart_account`.** It has the same fee and no cap. If a vault transaction calls it
with the vault as the payer, the same delay exists. Keep such a vault nearly empty, or check the
fee just before execution.

### 9.2 The stake lockup custodian

`migrate_*_stakes` moves the staker, the withdrawer, and the lockup custodian (Stake `SetLockup`,
custodian `= W_i`). The Stake program needs the custodian to sign while a lockup is in force, and
the withdrawer at other times. `W_i` cannot sign, so the order of the CPIs follows the lockup:

| `vault_i(M)` is the custodian, and the lockup is… | Order | `SetLockup` signer |
|---|---|---|
| in force | withdrawer (the vault also signs as custodian), then custodian | `vault_i(M)` as custodian |
| not in force, and `vault_i(M)` is the withdrawer | custodian, then withdrawer | `vault_i(M)` as withdrawer |
| not in force, and another party is the withdrawer | custodian skipped (`NotAuthority`) | — |

In the third case, the custodian has no power: only the withdrawer can start a new lockup, and
that party had this power before the move. A withdrawer under a lockup that another custodian
holds is skipped (`Locked`). Integration test "moves the staker, withdrawer and custodian roles
that the vault holds".

### 9.3 Authorized voter of a vote account

Only the withdrawer of a vote account moves. If `vault_i(M)` is the authorized voter, it stays the
authorized voter until `W_i` (as the withdrawer) assigns a new one. The authorized voter can only
sign validator votes. It cannot withdraw, and it cannot change the commission or the validator
identity. The program does not move it, because changes of the authorized voter have per-epoch
rules that could block a batch.

### 9.4 Token roles that do not move

- **Close authority** of a token account of another owner, and of an account of `vault_i(M)` that
  moves by owner change (`SetAuthority(AccountOwner)` keeps the close authority): give a
  `CloseAccount` item for it.
- **Delegate** of a token account of another owner: no instruction can move this role. `vault_i(M)`
  can still spend these tokens.
- **Associated token accounts and accounts with the Token-2022 `ImmutableOwner` extension** cannot
  change their owner. `AccountOwner` skips them (`Unsupported`); `migrate_*_tokens` moves their
  balance.

These are completeness limits. What does not move stays under `Gov(M)`, as before. The planner
that finds these roles is not part of this port (section 10.2).

### 9.5 Policies and spending limits on the successor

The governance check compares the signers, the threshold, the time lock and the settings
authority. It does not compare the **spending limits** or the **policies** of `S(M)`. At creation,
`S(M)` has none (S1 step 4). Later, one can exist only if `Gov(S(M))` approved it or the settings
authority created it. A spending limit or a policy (for example a spending limit policy or a
program interaction policy) can let fewer than the threshold of signers, or another key, move the
assets of `W_i` after the move.

This gives no new party a power only if the members of `M` approved each of these spending limits
and policies. A drift attack (S4) is still blocked, but this sequence is not: the successor
governance changes, a policy is added, the governance changes back to `Gov(M)`, then the move
executes. Each step needs the approval of `Gov(S(M))` or of its settings authority at that time.

**Precondition for the members.** Before they approve a migration, and before they execute an old
approved batch, the members must list the spending limits and the policies of `S(M)` and remove
those that they do not want. The program does not enforce this.

The v4 spending limits of `M` stay active after the migration. They apply only to `vault_i(M)`,
not to the moved assets (S3). The members should remove them.

### 9.6 The v4 rent collector is dropped

`Settings` has no rent collector. The check does not compare it, and the successor does not get
it. In v4, the rent collector receives only the rent of closed transaction accounts, which the
proposers paid. It has no power over vault assets. In the smart account program, the rent of a
closed account goes back to its payer.

### 9.7 Approved transactions on the successor

The governance check compares the configuration only. It does not look at smart account
transactions that `Gov(S(M))` approved earlier. These were approved by the same members, so S5
holds, with the same precondition as section 9.5.

### 9.8 Upgrade authorities

`V` cannot change (A2). `R` can change while it has an upgrade authority (A3). A harmful upgrade
of `R` can take every asset in every smart account, including the successor smart accounts. No
design of the migrate instructions can prevent that. Recommended: put the `R` upgrade authority
behind a multisig with a time lock, and publish the verifiable build hash.

The migration adds about 167 KB to the program binary (1,240,432 to 1,407,752 bytes). The upgrade
needs a `ProgramData` account with enough space.

### 9.9 Unsupported assets

These do not move. They stay under `Gov(M)`:

- **Loader-v4 programs.** Their `TransferAuthority` needs the new authority to sign, and `W_i`
  cannot sign during the v4 execution.
- Durable nonce accounts.
- Tokens with a transfer hook, non-transferable tokens, paused mints, and frozen accounts
  (`Unsupported` or `Frozen`).
- The delegate role on token accounts of other owners (only the owner can change a delegate).
- The update authority of a Token-2022 token group.
- Token-2022 confidential balances. `migrate_*_tokens` moves the public balance. With
  `close_source`, it closes the source only if Token-2022 `CloseAccount` accepts it.

### 9.10 The source multisig is not frozen

The migration does not close or freeze `M`. After the move:

- `M` keeps its members, its v4 spending limits, and its power over `vault_i(M)`. Assets that
  arrive at `vault_i(M)` later stay under `Gov(M)`, not `Gov(S(M))`.
- `Gov(M)` and `Gov(S(M))` can change on their own. If they differ, every later migrate call fails
  (6127) until the members make them equal again.
- Roles that do not move (sections 9.3, 9.4, 9.9) stay with `vault_i(M)`.

The members should keep `M` until no asset or role is left there, and then remove its spending
limits. Users who send assets to the old vault address must get the new address.

### 9.11 Memo size

A call with 64 stake accounts (192 outcomes) leaves about 1.8 KB for the memo under the 10 KiB CPI
data limit of the event log. A longer memo fails the call. Unit test
`a_full_migration_event_fits_in_one_log_event_cpi`.

## 10. Evidence and open work

### 10.1 What is checked by machine

| Evidence | What it checks | Command |
|---|---|---|
| `src/migration/tests.rs` (32 tests) | The successor seed and PDA; the v4 and v3 decoders on mainnet accounts; the mirror, the hint and every drift; the settings invariant on mainnet mirrors; the v3 authority map; the item count; the ATA derivation; every reader on any bytes; the Token and Token-2022 layouts and every authority kind; the token instruction encodings against `spl-token`; the event encoding and size | `cargo test -p squads-smart-account-program migration` |
| `tests/migration/test/v4-migration.test.ts` (18 tests) | Creation and fee; each class; skips; Token-2022 extension and metadata authorities; stake roles and lockup; the guards 2006, 3010, 3012, 6015, 6127, 6128, 6129, 6130, 6131 | `cd tests/migration && npm test` |
| `tests/migration/test/v3-migration.test.ts` (7 tests) | Creation; authority `n` to smart account `n − 1`; SOL, tokens and stakes; the guards 3010, 6032, 6127, 6132 | same |

### 10.2 Open work

1. **External audit** of `src/instructions/migrate/`, `src/migration/` and the changes to
   `src/events/`, with this document as the specification.
2. **Machine proofs.** The v4.5 design has Kani proofs of the governance functions and TLA+ models
   (squatting, drift, fee, stake order). Port them, or show that the v4.5 proofs cover the same
   functions.
3. **Property tests** of the readers against the official encoders (`solana-stake-interface`,
   `solana-vote-interface`, `spl-token-2022-interface`). The unit tests here use hand-built and
   `spl-token` encoded data.
4. **Planner and CLI.** They find the assets and roles of each vault, check the preconditions of
   sections 9.5 and 11.6, and build the proposals. They are not part of this port.

## 11. The v3 lineage

The program also moves the assets of a Squads v3 multisig (Squads MPL) to a successor. The design
is the same as for v4. This section gives only the differences. Sections 3, 5, 8 and 10 apply
without change.

### 11.1 System model

| Symbol | Definition | Meaning |
|---|---|---|
| `L` | `SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu` | Squads v3 (frozen) |
| `Q` | `SMPLvKJwsyNGD6xf7Ph6VRpDGPa3DXV4uPHcTAnXe6r` | The v3 roles program. `R` never reads it (section 11.6) |
| `M3` | `PDA_L("squad", create_key, "multisig", bump)` | A v3 multisig |
| `auth_j(M3)` | `PDA_L("squad", M3, j (u32 LE), "authority", bump)` | v3 authority (vault) `j` |
| `S(M3)` | `PDA_R("smart_account", "settings", seed(L, M3), bump)` | The successor of `M3` |
| `f(j)` | `j − 1`, for `j` in 1..=256 | The successor smart account index of authority `j` |

v3 has no permissions, time lock or config authority. Every v3 member creates, votes and
executes, and only v3 transactions of authority 0 change the configuration. Thus:

```
Gov(M3)     = (keys, threshold)
Mirror(M3)  = (keys, each with Initiate | Vote | Execute; threshold; time_lock 0; no settings authority)
```

`create_smart_account_from_v3` writes `Mirror(M3)`.

### 11.2 Trust assumption A2′

The code at `L` is the v3 source, and `L` has no upgrade authority. Check:
`solana program show SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu` shows `Authority: none`.
`tests/migration/fixtures/SHA256SUMS` pins the mainnet binary that the integration tests run.

### 11.3 Assumption A5′ and the threat model

A5′: the adversary does not control a threshold of `Gov(M3)`. The threat model of section 5
applies with `M3` for `M` and `auth_j(M3)` for `vault_i(M)`. In v3, every member can create a
transaction, so a v3 member below the threshold can propose anything; the proofs allow it.

### S1′. Lineage

> `S(M3)` exists only if `create_smart_account_from_v3` executed with a signature of `auth_j(M3)`
> for some `j` in 1..=256.

**Proof.** The steps of S1 apply, with these changes.

1. The seed includes the program address: `seed(L, M3)`. `seed(V, M)` and `seed(L, M3)` differ for
   every `M` and `M3` (R9′), so the two lineages never share a successor.
2. **`create_smart_account_from_v4`** requires a source owned by `V`. `M3` is owned by `L`, so it
   fails with `IllegalAccountOwner` (6032). Integration test "fails for a v3 multisig given to the
   v4 instruction".
3. **`create_smart_account_from_v3`** requires (O2′): `source_multisig` owned by `L` with the `Ms`
   discriminator; `1 ≤ authority_index ≤ 256`; `source_vault = auth_j(source_multisig)` under `L`
   (`seeds::program = L`), as a signer; the new account at
   `PDA_R("smart_account", "settings", seed(L, source_multisig))`. ∎

### S2′. Authorization

> Each execution of a v3 creation or migrate instruction for `M3` is part of a v3 transaction of
> `M3` that reached `ExecuteReady`, and a member executes it.

**Proof.** `auth_j(M3)` signs only in `execute_transaction` and `execute_instruction` of `L`
(O7′). Both require `ExecuteReady`: the approvals reached the threshold of `Gov(M3)`. The content
is fixed before the votes (`add_instruction` needs `Draft`).

**Difference from v4.** v3 does not check `ms_change_index` at execution. A transaction that
reached `ExecuteReady` stays executable after the v3 members change. This gives the adversary
nothing: `create_smart_account_from_v3` mirrors `Gov(M3)` at execution, and each migrate checks
equality at execution (S4′). A stale approval can act only with the current governance. ∎

### S3′. Destination integrity

> Every asset that a v3 migrate instruction moves goes to `W_f(j)` or `ATA(W_f(j))`, where `j` is
> the index of the signing authority.

**Proof.** The seeds of `source_vault` include `authority_index` (O2′), so it is the index of the
signer. `smart_account` must be `PDA_R("smart_account", S(M3), "smart_account", f(authority_index))`.
The range constraint (error 6132) is on the first account, and Anchor checks constraints in
account order. Thus the `smart_account` seed sees only values in 1..=256. `f` is one-to-one, so
two authorities never share a smart account (unit test
`v3_authority_n_maps_to_account_n_minus_1_from_1_to_256_only`). The movers are the same code as
for v4 (O3, O4). Integration tests "moves the SOL of authority n to smart account n - 1" and
"fails for authority index 257". ∎

### S4′. Governance equality at execution

> Each v3 migrate instruction moves an asset only when `Gov(S(M3)) = Mirror(M3)` at that time.

**Proof.** `MigrationAccountsV3::begin` decodes `M3` (owner `L`, discriminator, bounds) and calls
`mirror_v3` and `check_mirrored` before any CPI (O5′). It compares the signers with their
permissions, the threshold, the time lock and the settings authority. Steps 2 and 3 of S4 apply.
Unit test `v3_mirrored_settings_pass_the_check_and_member_drift_fails_it`; integration test
"fails after the v3 keys change" (6127). ∎

### S5′. Control preservation

The table of S5 applies, with these changes:

- **Before the move:** a v3 transaction that `Gov(M3)` approved; v3 has no spending limits; the
  third-party powers on the asset itself.
- **After the move:** a smart account transaction that `Gov(S(M3))` approves. By S4′, its signers
  and threshold are those of `M3`, each signer has the powers that it had in v3, there is no time
  lock (v3 has none), and only the successor's own settings transactions change the configuration
  (as v3 transactions of authority 0 do). The third-party powers do not change. Section 9.5
  applies to the spending limits and policies of `S(M3)`.

No party gets a power that it did not have. ∎

### 11.4 Code obligations

| ID | Obligation | Code | Evidence |
|---|---|---|---|
| **O2′** | `source_multisig` owned by `L`; `1 ≤ authority_index ≤ 256` (first constraint); `source_vault = auth_j` under `L`, signer; `settings = S(M3)`; `smart_account = W_f(j)`. | `MigrationAccountsV3` in `src/instructions/migrate/common.rs`; `create_from.rs` | Integration tests: 6132 for authority 257; 3010 for a call that v3 did not sign. Unit test `v3_authority_pda_matches_a_mainnet_signer`. |
| **O5′** | `check_mirrored` runs before any CPI, on `M3` decoded with the owner, discriminator and bound checks. | `MigrationAccountsV3::begin`, `src/migration/v3.rs` | Unit tests `mainnet_v3_multisigs_decode_and_match_their_pda`, `v3_mirror_gives_every_member_every_permission_and_nothing_else`, `v3_mirrored_settings_pass_the_check_and_member_drift_fails_it`; integration test (6127). |
| **O7′** | `L` signs as `auth_j(M3)` only in `execute_transaction` and `execute_instruction`. | v3 source: `programs/squads-mpl/src/lib.rs` | Review of the v3 source (every `invoke_signed` site). A2′ links the source to the binary. |
| **O9′** | The v3 reader ignores bytes after the keys (v3 grows the account by 10 keys at a time) and refuses short data. | `decode_v3_multisig` | Unit test `v3_decoder_ignores_headroom_and_refuses_other_data`; mainnet fixtures. |

O3, O4, O6, O8 and O9 apply without change: the v3 instructions call the same movers.

### 11.5 Liveness

Section 8 applies. A v3 transaction can hold up to 255 instructions, and `execute_instruction`
runs them in order. Put the successor creation first and SOL last. A failed instruction blocks the
next ones, but the skip outcomes keep most items from failing. The members can cancel a blocked
transaction (v3 `cancel_transaction`) and plan again.

### 11.6 Residuals of the v3 lineage

1. **Roles delegates.** A v3 member can be a delegate of `Q`. Only `Q` signs for it, and only into
   `L`, so it can never sign in `R`. The successor copies the keys as they are. The program does
   not check for delegates, because it never reads `Q` (an upgradeable program), and the planner
   that finds them is not part of this port. The members must replace each delegate with its
   wallet in v3 before the migration. Otherwise the successor has a signer that nobody can sign
   for, and the threshold can be out of reach.
2. **Off-curve members** (both lineages): a member that only a program can sign for is copied as
   it is. Check that the wallet members can reach the threshold.
3. **Assets at `M3` and at `auth_0(M3)`** cannot move. `L` never signs as them outside `L`.
4. **Authorities above 256** have no successor smart account and cannot move.
5. **Time lock.** The successor has no time lock (as v3). The check requires time lock 0, so set a
   time lock only after the last move.
6. **SBPF v0.** `L` is an SBPF v0 binary. If the runtime ever stops running SBPF v0, `L` stops, and
   the migration of its assets stops with it.
