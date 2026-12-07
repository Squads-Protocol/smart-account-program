# Migration tests

LiteSVM tests of the v3 and v4 migration instructions. The tests run the mainnet v3 and v4
programs, so the source vault signs the same way as on mainnet: in a vault transaction (v4) or a
v3 transaction that the members approved.

## Run

```sh
npm install
npm run build:program   # builds target/deploy/squads_smart_account_program.so
npm test                # checks the fixture hashes, then runs the tests
npm run typecheck
```

Build the program without the `testing` feature. The tests load it at the mainnet program ID.

## Fixtures

`fixtures/SHA256SUMS` holds the hash of each fixture. `npm test` stops if a hash does not match.

| File | Source |
|---|---|
| `v4-mainnet/squads_v4.so` | v4 program `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`, mainnet dump |
| `v4-mainnet/program_config.json` | v4 program config account, mainnet dump |
| `v4-mainnet/spl_token_2022.so` | Token-2022, mainnet dump (replaces the LiteSVM default) |
| `v3-mainnet/squads_mpl.so` | v3 program `SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu`, mainnet dump |

## Layout

- `test/support/svm.ts`: the LiteSVM setup, the program IDs and the send helpers.
- `test/support/v4.ts`, `test/support/v3.ts`: minimal clients of the v4 and v3 programs.
- `test/support/smartAccount.ts`: the migration instruction builders, the successor PDAs, and
  decoders for the successor settings and the migration events.
- `test/support/assets.ts`: plants mints, token accounts (with Token-2022 extensions), stake
  accounts, vote accounts and `ProgramData` accounts.
- `test/v4-migration.test.ts`, `test/v3-migration.test.ts`: the tests.

The unit tests in `programs/squads_smart_account_program/src/migration/tests.rs` cover the
account readers, the governance mirror and the encoders. These tests cover the CPIs.
