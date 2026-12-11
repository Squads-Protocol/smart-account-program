import * as smartAccount from "@sqds/smart-account";
import * as web3 from "@solana/web3.js";
import assert from "assert";
import {
  createAutonomousMultisig,
  createLocalhostConnection,
  createMintAndTransferTo,
  generateSmartAccountSigners,
  getTestProgramId,
  TestMembers,
} from "../../utils";
import { AccountMeta } from "@solana/web3.js";
import { getSmartAccountPda, generated, utils } from "@sqds/smart-account";
import {
  createAssociatedTokenAccount,
  createTransferInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  TOKEN_PROGRAM_ID,
  transfer,
} from "@solana/spl-token";

const { Settings, Proposal, Policy } = smartAccount.accounts;
const programId = getTestProgramId();
const connection = createLocalhostConnection();

describe("Flow / ProgramInteractionPolicy", () => {
  let members: TestMembers;

  before(async () => {
    members = await generateSmartAccountSigners(connection);
  });

  // it("Program Interaction Policy", async () => {
  //   // Create new autonomous smart account with 1/1 threshold for easy testing
  //   const settingsPda = (
  //     await createAutonomousMultisig({
  //       connection,
  //       members,
  //       threshold: 1,
  //       timeLock: 0,
  //       programId,
  //     })
  //   )[0];

  //   // Use seed 1 for the first policy on this smart account
  //   const policySeed = 1;

  //   let [sourceSmartAccountPda] = await getSmartAccountPda({
  //     settingsPda,
  //     accountIndex: 0,
  //     programId,
  //   });

  //   let [destinationSmartAccountPda] = await getSmartAccountPda({
  //     settingsPda,
  //     accountIndex: 1,
  //     programId,
  //   });

  //   let [mint, mintDecimals] = await createMintAndTransferTo(
  //     connection,
  //     members.voter,
  //     sourceSmartAccountPda,
  //     1_500_000_000
  //   );

  //   let sourceTokenAccount = await getAssociatedTokenAddressSync(
  //     mint,
  //     sourceSmartAccountPda,
  //     true
  //   );
  //   let destinationTokenAccount = getAssociatedTokenAddressSync(
  //     mint,
  //     destinationSmartAccountPda,
  //     true
  //   );

  //   await getOrCreateAssociatedTokenAccount(
  //     connection,
  //     members.voter,
  //     mint,
  //     destinationSmartAccountPda,
  //     true
  //   );

  //   // Create policy creation payload
  //   const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
  //     {
  //       __kind: "ProgramInteraction",
  //       fields: [
  //         {
  //           accountIndex: 0,
  //           preHook: null,
  //           postHook: null,
  //           instructionsConstraints: [
  //             {
  //               programId: TOKEN_PROGRAM_ID,
  //               dataConstraints: [
  //                 {
  //                   dataOffset: 0,
  //                   // Only allow TokenProgram.Transfer
  //                   dataValue: { __kind: "U8", fields: [3] },
  //                   // Only allow TokenProgram.Transfer
  //                   operator: generated.DataOperator.Equals,
  //                 },
  //               ],
  //               accountConstraints: [
  //                 {
  //                   // Destination of the transfer
  //                   accountIndex: 1,
  //                   accountConstraint: {
  //                     __kind: "Pubkey",
  //                     fields: [[destinationTokenAccount]],
  //                   },
  //                   owner: null,
  //                 },
  //               ],
  //             },
  //           ],
  //           spendingLimits: [
  //             {
  //               mint,
  //               timeConstraints: {
  //                 start: 0,
  //                 expiration: null,
  //                 // 10 Second spending limit
  //                 period: { __kind: "Custom", fields: [5] },
  //               },
  //               quantityConstraints: {
  //                 maxPerPeriod: 1_000_000_000,
  //               },
  //             },
  //           ],
  //         },
  //       ],
  //     };

  //   const transactionIndex = BigInt(1);

  //   const [policyPda] = smartAccount.getPolicyPda({
  //     settingsPda,
  //     policySeed,
  //     programId,
  //   });
  //   // Create settings transaction with PolicyCreate action
  //   let signature = await smartAccount.rpc.createSettingsTransaction({
  //     connection,
  //     feePayer: members.proposer,
  //     settingsPda,
  //     transactionIndex,
  //     creator: members.proposer.publicKey,
  //     actions: [
  //       {
  //         __kind: "PolicyCreate",
  //         seed: policySeed,
  //         policyCreationPayload,
  //         signers: [
  //           {
  //             key: members.voter.publicKey,
  //             permissions: { mask: 7 },
  //           },
  //         ],
  //         threshold: 1,
  //         timeLock: 0,
  //         startTimestamp: null,
  //         expirationArgs: null,
  //       },
  //     ],
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Create proposal for the transaction
  //   signature = await smartAccount.rpc.createProposal({
  //     connection,
  //     feePayer: members.proposer,
  //     settingsPda,
  //     transactionIndex,
  //     creator: members.proposer,
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Approve the proposal (1/1 threshold)
  //   signature = await smartAccount.rpc.approveProposal({
  //     connection,
  //     feePayer: members.voter,
  //     settingsPda,
  //     transactionIndex,
  //     signer: members.voter,
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Execute the settings transaction
  //   signature = await smartAccount.rpc.executeSettingsTransaction({
  //     connection,
  //     feePayer: members.almighty,
  //     settingsPda,
  //     transactionIndex,
  //     signer: members.almighty,
  //     rentPayer: members.almighty,
  //     policies: [policyPda],
  //     sendOptions: {
  //       skipPreflight: true,
  //     },
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Check the policy state
  //   const policyAccount = await Policy.fromAccountAddress(
  //     connection,
  //     policyPda
  //   );
  //   let policyState = policyAccount.policyState;
  //   let programInteractionPolicy = policyState
  //     .fields[0] as smartAccount.generated.ProgramInteractionPolicy;
  //   let spendingLimit = programInteractionPolicy.spendingLimits[0];
  //   assert.equal(
  //     spendingLimit.usage.remainingInPeriod.toString(),
  //     "1000000000"
  //   );
  //   let lastReset = spendingLimit.usage.lastReset.toString();

  //   assert.strictEqual(
  //     policyAccount.settings.toString(),
  //     settingsPda.toString()
  //   );
  //   assert.strictEqual(policyAccount.threshold, 1);
  //   assert.strictEqual(policyAccount.timeLock, 0);

  //   // Try transfer SOL via creating a transaction and proposal
  //   const policyTransactionIndex = BigInt(1);

  //   // Create SPL token transfer instruction
  //   const tokenTransferIxn = createTransferInstruction(
  //     sourceTokenAccount, // source token account
  //     destinationTokenAccount, // destination token account
  //     sourceSmartAccountPda, // authority
  //     500_000_000n // amount
  //   );

  //   // Create transaction message
  //   const message = new web3.TransactionMessage({
  //     payerKey: sourceSmartAccountPda,
  //     recentBlockhash: (await connection.getLatestBlockhash()).blockhash,
  //     instructions: [tokenTransferIxn],
  //   });

  //   let { transactionMessageBytes, compiledMessage } =
  //     utils.transactionMessageToMultisigTransactionMessageBytes({
  //       message,
  //       addressLookupTableAccounts: [],
  //       smartAccountPda: sourceSmartAccountPda,
  //     });

  //   const policyPayload: smartAccount.generated.PolicyPayload = {
  //     __kind: "ProgramInteraction",
  //     fields: [
  //       {
  //         instructionConstraintIndices: new Uint8Array([0]),
  //         transactionPayload: {
  //           __kind: "AsyncTransaction",
  //           fields: [
  //             {
  //               accountIndex: 0,
  //               ephemeralSigners: 0,
  //               transactionMessage: transactionMessageBytes,
  //               memo: null,
  //             },
  //           ],
  //         },
  //       },
  //     ],
  //   };

  //   // Create a transaction
  //   signature = await smartAccount.rpc.createPolicyTransaction({
  //     connection,
  //     feePayer: members.voter,
  //     policy: policyPda,
  //     accountIndex: 0,
  //     transactionIndex: policyTransactionIndex,
  //     creator: members.voter.publicKey,
  //     policyPayload,
  //     sendOptions: {
  //       skipPreflight: true,
  //     },
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Create proposal for the transaction
  //   signature = await smartAccount.rpc.createProposal({
  //     connection,
  //     feePayer: members.voter,
  //     settingsPda: policyPda,
  //     transactionIndex: policyTransactionIndex,
  //     creator: members.voter,
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Approve the proposal (1/1 threshold)
  //   signature = await smartAccount.rpc.approveProposal({
  //     connection,
  //     feePayer: members.voter,
  //     settingsPda: policyPda,
  //     transactionIndex: policyTransactionIndex,
  //     signer: members.voter,
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   let remainingAccounts: AccountMeta[] = [];

  //   for (const [
  //     index,
  //     accountKey,
  //   ] of compiledMessage.staticAccountKeys.entries()) {
  //     if (accountKey.equals(sourceSmartAccountPda)) {
  //       remainingAccounts.push({
  //         pubkey: accountKey,
  //         isWritable: compiledMessage.isAccountWritable(index),
  //         isSigner: false,
  //       });
  //     } else {
  //       remainingAccounts.push({
  //         pubkey: accountKey,
  //         isWritable: compiledMessage.isAccountWritable(index),
  //         isSigner: false,
  //       });
  //     }
  //   }
  //   // Airdrop SOL to the source smart account
  //   let airdropSignature = await connection.requestAirdrop(
  //     sourceSmartAccountPda,
  //     2_000_000_000
  //   );
  //   await connection.confirmTransaction(airdropSignature);

  //   // Execute the transaction
  //   signature = await smartAccount.rpc.executePolicyTransaction({
  //     connection,
  //     feePayer: members.voter,
  //     policy: policyPda,
  //     transactionIndex: policyTransactionIndex,
  //     signer: members.voter.publicKey,
  //     anchorRemainingAccounts: remainingAccounts,
  //     sendOptions: {
  //       skipPreflight: true,
  //     },
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Check the balances & policy state
  //   let sourceBalance = await connection.getTokenAccountBalance(
  //     sourceTokenAccount
  //   );
  //   let destinationBalance = await connection.getTokenAccountBalance(
  //     destinationTokenAccount
  //   );
  //   assert.strictEqual(sourceBalance.value.amount, "1000000000");
  //   assert.strictEqual(destinationBalance.value.amount, "500000000");

  //   // Policy state
  //   let policyData = await Policy.fromAccountAddress(connection, policyPda, {
  //     commitment: "processed",
  //   });
  //   policyState = policyData.policyState;
  //   programInteractionPolicy = policyState
  //     .fields[0] as smartAccount.generated.ProgramInteractionPolicy;
  //   spendingLimit = programInteractionPolicy.spendingLimits[0];
  //   assert.equal(spendingLimit.usage.remainingInPeriod.toString(), "500000000");

  //   let modifiedTokenTransfer = tokenTransferIxn;
  //   modifiedTokenTransfer.keys[2].isWritable = true;

  //   let synchronousPayload =
  //     utils.instructionsToSynchronousTransactionDetailsV2({
  //       vaultPda: sourceSmartAccountPda,
  //       members: [members.voter.publicKey],
  //       transaction_instructions: [tokenTransferIxn],
  //     });

  //   let syncPolicyPayload: smartAccount.generated.PolicyPayload = {
  //     __kind: "ProgramInteraction",
  //     fields: [
  //       {
  //         instructionConstraintIndices: new Uint8Array([0]),
  //         transactionPayload: {
  //           __kind: "SyncTransaction",
  //           fields: [
  //             {
  //               accountIndex: 0,
  //               instructions: synchronousPayload.instructions,
  //             },
  //           ],
  //         },
  //       },
  //     ],
  //   };

  //   // Attempt to do the same with a synchronous instruction
  //   signature = await smartAccount.rpc.executePolicyPayloadSync({
  //     connection,
  //     feePayer: members.voter,
  //     policy: policyPda,
  //     accountIndex: 0,
  //     numSigners: 1,
  //     policyPayload: syncPolicyPayload,
  //     instruction_accounts: synchronousPayload.accounts,
  //     signers: [members.voter],
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Check the balances & policy state
  //   sourceBalance = await connection.getTokenAccountBalance(sourceTokenAccount);
  //   destinationBalance = await connection.getTokenAccountBalance(
  //     destinationTokenAccount
  //   );
  //   assert.strictEqual(sourceBalance.value.amount, "500000000");
  //   assert.strictEqual(destinationBalance.value.amount, "1000000000");

  //   // Check the policy state
  //   policyData = await Policy.fromAccountAddress(connection, policyPda, {
  //     commitment: "processed",
  //   });
  //   policyState = policyData.policyState;
  //   assert.strictEqual(policyState.__kind, "ProgramInteraction");
  //   programInteractionPolicy = policyState
  //     .fields[0] as smartAccount.generated.ProgramInteractionPolicy;
  //   spendingLimit = programInteractionPolicy.spendingLimits[0];
  //   assert.equal(spendingLimit.usage.remainingInPeriod.toString(), "0");
  //   assert.equal(spendingLimit.usage.lastReset.toString(), lastReset);

  //   // Try to transfer more than the policy allows
  //   await assert.rejects(
  //     smartAccount.rpc.executePolicyPayloadSync({
  //       connection,
  //       feePayer: members.voter,
  //       policy: policyPda,
  //       accountIndex: 0,
  //       numSigners: 1,
  //       policyPayload: syncPolicyPayload,
  //       instruction_accounts: synchronousPayload.accounts,
  //       signers: [members.voter],
  //       programId,
  //     }),
  //     (err: any) => {
  //       assert.ok(
  //         err
  //           .toString()
  //           .includes("ProgramInteractionInsufficientTokenAllowance")
  //       );
  //       return true;
  //     }
  //   );
  //   // Wait 6 seconds and retry to get the spending limit to reset
  //   await new Promise((resolve) => setTimeout(resolve, 5000));

  //   let signatureAfter = await smartAccount.rpc.executePolicyPayloadSync({
  //     connection,
  //     feePayer: members.voter,
  //     policy: policyPda,
  //     accountIndex: 0,
  //     numSigners: 1,
  //     policyPayload: syncPolicyPayload,
  //     instruction_accounts: synchronousPayload.accounts,
  //     signers: [members.voter],
  //     sendOptions: {
  //       skipPreflight: true,
  //     },
  //     programId,
  //   });
  //   await connection.confirmTransaction(signatureAfter);

  //   // Check the balances & policy state
  //   sourceBalance = await connection.getTokenAccountBalance(sourceTokenAccount);
  //   destinationBalance = await connection.getTokenAccountBalance(
  //     destinationTokenAccount
  //   );
  //   assert.strictEqual(sourceBalance.value.amount, "0");
  //   assert.strictEqual(destinationBalance.value.amount, "1500000000");

  //   // Policy state
  //   policyData = await Policy.fromAccountAddress(connection, policyPda, {
  //     commitment: "processed",
  //   });
  //   policyState = policyData.policyState;
  //   programInteractionPolicy = policyState
  //     .fields[0] as smartAccount.generated.ProgramInteractionPolicy;
  //   spendingLimit = programInteractionPolicy.spendingLimits[0];
  //   // Should have reset
  //   assert.equal(spendingLimit.usage.remainingInPeriod.toString(), "500000000");
  // });

  // it("Program Interaction Policy - Account Data Constraints", async () => {
  //   // Create new autonomous smart account with 1/1 threshold for easy testing
  //   const settingsPda = (
  //     await createAutonomousMultisig({
  //       connection,
  //       members,
  //       threshold: 1,
  //       timeLock: 0,
  //       programId,
  //     })
  //   )[0];

  //   // Use seed 1 for the first policy on this smart account
  //   const policySeed = 1;
  //   let randomAccountPublicKey = web3.Keypair.generate().publicKey;

  //   let [sourceSmartAccountPda] = await getSmartAccountPda({
  //     settingsPda,
  //     accountIndex: 0,
  //     programId,
  //   });

  //   let [destinationSmartAccountPda] = await getSmartAccountPda({
  //     settingsPda,
  //     accountIndex: 1,
  //     programId,
  //   });

  //   let [mint, mintDecimals] = await createMintAndTransferTo(
  //     connection,
  //     members.voter,
  //     sourceSmartAccountPda,
  //     1_500_000_000
  //   );

  //   let sourceTokenAccount = await getAssociatedTokenAddressSync(
  //     mint,
  //     sourceSmartAccountPda,
  //     true
  //   );

  //   let destinationTokenAccount = getAssociatedTokenAddressSync(
  //     mint,
  //     destinationSmartAccountPda,
  //     true
  //   );
  //   let randomDestinationTokenAccount = getAssociatedTokenAddressSync(
  //     mint,
  //     randomAccountPublicKey,
  //     true
  //   );

  //   await getOrCreateAssociatedTokenAccount(
  //     connection,
  //     members.voter,
  //     mint,
  //     destinationSmartAccountPda,
  //     true
  //   );
  //   await getOrCreateAssociatedTokenAccount(
  //     connection,
  //     members.voter,
  //     mint,
  //     randomAccountPublicKey,
  //     true
  //   );

  //   // Create policy creation payload
  //   const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
  //     {
  //       __kind: "ProgramInteraction",
  //       fields: [
  //         {
  //           accountIndex: 0,
  //           preHook: null,
  //           postHook: null,
  //           instructionsConstraints: [
  //             {
  //               programId: TOKEN_PROGRAM_ID,
  //               dataConstraints: [
  //                 {
  //                   dataOffset: 0,
  //                   // Only allow TokenProgram.Transfer
  //                   dataValue: { __kind: "U8", fields: [3] },
  //                   // Only allow TokenProgram.Transfer
  //                   operator: generated.DataOperator.Equals,
  //                 },
  //               ],
  //               accountConstraints: [
  //                 {
  //                   // Destination of the transfer
  //                   accountIndex: 1,
  //                   accountConstraint: {
  //                     __kind: "AccountData",
  //                     fields: [
  //                       [
  //                         // Owner of the destination token account must be the destination smart account
  //                         {
  //                           dataOffset: 32,
  //                           dataValue: {
  //                             __kind: "U8Slice",
  //                             fields: [destinationSmartAccountPda.toBuffer()],
  //                           },
  //                           operator: generated.DataOperator.Equals,
  //                         },
  //                       ],
  //                     ],
  //                   },
  //                   owner: TOKEN_PROGRAM_ID,
  //                 },
  //               ],
  //             },
  //           ],
  //           spendingLimits: [],
  //         },
  //       ],
  //     };

  //   const transactionIndex = BigInt(1);

  //   const [policyPda] = smartAccount.getPolicyPda({
  //     settingsPda,
  //     policySeed,
  //     programId,
  //   });
  //   // Create settings transaction with PolicyCreate action
  //   let signature = await smartAccount.rpc.createSettingsTransaction({
  //     connection,
  //     feePayer: members.proposer,
  //     settingsPda,
  //     transactionIndex,
  //     creator: members.proposer.publicKey,
  //     actions: [
  //       {
  //         __kind: "PolicyCreate",
  //         seed: policySeed,
  //         policyCreationPayload,
  //         signers: [
  //           {
  //             key: members.voter.publicKey,
  //             permissions: { mask: 7 },
  //           },
  //         ],
  //         threshold: 1,
  //         timeLock: 0,
  //         startTimestamp: null,
  //         expirationArgs: null,
  //       },
  //     ],
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Create proposal for the transaction
  //   signature = await smartAccount.rpc.createProposal({
  //     connection,
  //     feePayer: members.proposer,
  //     settingsPda,
  //     transactionIndex,
  //     creator: members.proposer,
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Approve the proposal (1/1 threshold)
  //   signature = await smartAccount.rpc.approveProposal({
  //     connection,
  //     feePayer: members.voter,
  //     settingsPda,
  //     transactionIndex,
  //     signer: members.voter,
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Execute the settings transaction
  //   signature = await smartAccount.rpc.executeSettingsTransaction({
  //     connection,
  //     feePayer: members.almighty,
  //     settingsPda,
  //     transactionIndex,
  //     signer: members.almighty,
  //     rentPayer: members.almighty,
  //     policies: [policyPda],
  //     sendOptions: {
  //       skipPreflight: true,
  //     },
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Check the policy state
  //   const policyAccount = await Policy.fromAccountAddress(
  //     connection,
  //     policyPda
  //   );
  //   let policyState = policyAccount.policyState;
  //   let programInteractionPolicy = policyState
  //     .fields[0] as smartAccount.generated.ProgramInteractionPolicy;
  //   let instructionConstraint =
  //     programInteractionPolicy.instructionsConstraints[0];
  //   let accountConstraint = instructionConstraint.accountConstraints[0];
  //   let dataConstraint = instructionConstraint.dataConstraints[0];

  //   assert.strictEqual(accountConstraint.accountIndex, 1);
  //   assert.strictEqual(
  //     accountConstraint.accountConstraint.__kind,
  //     "AccountData"
  //   );

  //   assert.strictEqual(
  //     policyAccount.settings.toString(),
  //     settingsPda.toString()
  //   );
  //   assert.strictEqual(policyAccount.threshold, 1);
  //   assert.strictEqual(policyAccount.timeLock, 0);

  //   // Create SPL token transfer instruction
  //   const tokenTransferIxn = createTransferInstruction(
  //     sourceTokenAccount, // source token account
  //     destinationTokenAccount, // destination token account
  //     sourceSmartAccountPda, // authority
  //     500_000_000n // amount
  //   );
  //   // Make the authority writable to make it compatible with the util function
  //   tokenTransferIxn.keys[2].isWritable = true;

  //   // Create transaction message
  //   const message = new web3.TransactionMessage({
  //     payerKey: sourceSmartAccountPda,
  //     recentBlockhash: (await connection.getLatestBlockhash()).blockhash,
  //     instructions: [tokenTransferIxn],
  //   });

  //   let syncPayload = utils.instructionsToSynchronousTransactionDetailsV2({
  //     vaultPda: sourceSmartAccountPda,
  //     members: [members.voter.publicKey],
  //     transaction_instructions: [tokenTransferIxn],
  //   });

  //   const policyPayload: smartAccount.generated.PolicyPayload = {
  //     __kind: "ProgramInteraction",
  //     fields: [
  //       {
  //         instructionConstraintIndices: new Uint8Array([0]),
  //         transactionPayload: {
  //           __kind: "SyncTransaction",
  //           fields: [
  //             {
  //               accountIndex: 0,
  //               instructions: syncPayload.instructions,
  //             },
  //           ],
  //         },
  //       },
  //     ],
  //   };

  //   // Attempt to do the same with a synchronous instruction
  //   signature = await smartAccount.rpc.executePolicyPayloadSync({
  //     connection,
  //     feePayer: members.voter,
  //     policy: policyPda,
  //     accountIndex: 0,
  //     numSigners: 1,
  //     policyPayload: policyPayload,
  //     instruction_accounts: syncPayload.accounts,
  //     signers: [members.voter],
  //     programId,
  //     sendOptions: {
  //       skipPreflight: true,
  //     },
  //   });
  //   await connection.confirmTransaction(signature);

  //   //
  //   // Airdrop SOL to the source smart account
  //   let airdropAmount = 2_000_000_000;
  //   let airdropSignature = await connection.requestAirdrop(
  //     sourceSmartAccountPda,
  //     2_000_000_000
  //   );
  //   await connection.confirmTransaction(airdropSignature);

  //   // Check the balances & policy state
  //   let sourceBalance = await connection.getTokenAccountBalance(
  //     sourceTokenAccount
  //   );
  //   let destinationBalance = await connection.getTokenAccountBalance(
  //     destinationTokenAccount
  //   );
  //   assert.strictEqual(sourceBalance.value.amount, "1000000000");
  //   assert.strictEqual(destinationBalance.value.amount, "500000000");

  //   // Policy state
  //   let policyData = await Policy.fromAccountAddress(connection, policyPda, {
  //     commitment: "processed",
  //   });
  //   policyState = policyData.policyState;
  //   programInteractionPolicy = policyState
  //     .fields[0] as smartAccount.generated.ProgramInteractionPolicy;

  //   let modifiedTokenTransfer = tokenTransferIxn;
  //   modifiedTokenTransfer.keys[2].isWritable = true;

  //   let synchronousPayload =
  //     utils.instructionsToSynchronousTransactionDetailsV2({
  //       vaultPda: sourceSmartAccountPda,
  //       members: [members.voter.publicKey],
  //       transaction_instructions: [tokenTransferIxn],
  //     });

  //   let syncPolicyPayload: smartAccount.generated.PolicyPayload = {
  //     __kind: "ProgramInteraction",
  //     fields: [
  //       {
  //         instructionConstraintIndices: new Uint8Array([0]),
  //         transactionPayload: {
  //           __kind: "SyncTransaction",
  //           fields: [
  //             {
  //               accountIndex: 0,
  //               instructions: synchronousPayload.instructions,
  //             },
  //           ],
  //         },
  //       },
  //     ],
  //   };

  //   // Attempt to do the same with a synchronous instruction
  //   signature = await smartAccount.rpc.executePolicyPayloadSync({
  //     connection,
  //     feePayer: members.voter,
  //     policy: policyPda,
  //     accountIndex: 0,
  //     numSigners: 1,
  //     policyPayload: syncPolicyPayload,
  //     instruction_accounts: synchronousPayload.accounts,
  //     signers: [members.voter],
  //     programId,
  //   });
  //   await connection.confirmTransaction(signature);

  //   // Check the balances & policy state
  //   sourceBalance = await connection.getTokenAccountBalance(sourceTokenAccount);
  //   destinationBalance = await connection.getTokenAccountBalance(
  //     destinationTokenAccount
  //   );
  //   assert.strictEqual(sourceBalance.value.amount, "500000000");
  //   assert.strictEqual(destinationBalance.value.amount, "1000000000");

  //   let invalidTokenTransferIxn = createTransferInstruction(
  //     sourceTokenAccount, // source token account
  //     randomDestinationTokenAccount, // destination token account
  //     sourceSmartAccountPda, // authority
  //     500_000_000n // amount
  //   );
  //   // Make the authority writable to make it compatible with the util function
  //   invalidTokenTransferIxn.keys[2].isWritable = true;

  //   let invalidSynchronousPayload =
  //     utils.instructionsToSynchronousTransactionDetailsV2({
  //       vaultPda: sourceSmartAccountPda,
  //       members: [members.voter.publicKey],
  //       transaction_instructions: [invalidTokenTransferIxn],
  //     });

  //   let invalidSyncPolicyPayload: smartAccount.generated.PolicyPayload = {
  //     __kind: "ProgramInteraction",
  //     fields: [
  //       {
  //         instructionConstraintIndices: new Uint8Array([0]),
  //         transactionPayload: {
  //           __kind: "SyncTransaction",
  //           fields: [
  //             {
  //               accountIndex: 0,
  //               instructions: invalidSynchronousPayload.instructions,
  //             },
  //           ],
  //         },
  //       },
  //     ],
  //   };

  //   // Try to transfer more than the policy allows; should fail
  //   await assert.rejects(
  //     smartAccount.rpc.executePolicyPayloadSync({
  //       connection,
  //       feePayer: members.voter,
  //       policy: policyPda,
  //       accountIndex: 0,
  //       numSigners: 1,
  //       policyPayload: invalidSyncPolicyPayload,
  //       instruction_accounts: invalidSynchronousPayload.accounts,
  //       signers: [members.voter],
  //       programId,
  //     }),
  //     /ProgramInteractionInvalidNumericValue/i // This is the error from @file_context_0
  //   );
  // });

  it("uses canonical mixed multi-ALT ordering for constraints and hooks", async () => {
    const settingsPda = (
      await createAutonomousMultisig({
        connection,
        members,
        threshold: 1,
        timeLock: 0,
        programId,
      })
    )[0];
    const [sourceSmartAccountPda] = getSmartAccountPda({
      settingsPda,
      accountIndex: 0,
      programId,
    });
    const [allowedDestinationSmartAccountPda] = getSmartAccountPda({
      settingsPda,
      accountIndex: 1,
      programId,
    });

    const [mint] = await createMintAndTransferTo(
      connection,
      members.voter,
      sourceSmartAccountPda,
      1_500_000_000
    );
    const sourceTokenAccount = getAssociatedTokenAddressSync(
      mint,
      sourceSmartAccountPda,
      true
    );
    const allowedDestinationTokenAccount = (
      await getOrCreateAssociatedTokenAccount(
        connection,
        members.voter,
        mint,
        allowedDestinationSmartAccountPda,
        true
      )
    ).address;
    const attackerTokenAccount = (
      await getOrCreateAssociatedTokenAccount(
        connection,
        members.voter,
        mint,
        members.executor.publicKey
      )
    ).address;
    const noopProgramId = new web3.PublicKey(
      "noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV"
    );

    const policySeed = 1;
    const [policyPda] = smartAccount.getPolicyPda({
      settingsPda,
      policySeed,
      programId,
    });
    const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
      {
        __kind: "LegacyProgramInteraction",
        fields: [
          {
            accountIndex: 0,
            preHook: null,
            postHook: {
              numExtraAccounts: 0,
              accountConstraints: [],
              instructionData: new Uint8Array(),
              programId: noopProgramId,
              passInnerInstructions: true,
            },
            instructionsConstraints: [
              {
                programId: TOKEN_PROGRAM_ID,
                accountConstraints: [
                  {
                    accountIndex: 0,
                    accountConstraint: {
                      __kind: "Pubkey",
                      fields: [[sourceTokenAccount]],
                    },
                    owner: null,
                  },
                  {
                    accountIndex: 1,
                    accountConstraint: {
                      __kind: "Pubkey",
                      fields: [[allowedDestinationTokenAccount]],
                    },
                    owner: null,
                  },
                ],
                dataConstraints: [],
              },
              {
                programId: noopProgramId,
                accountConstraints: [
                  {
                    accountIndex: 0,
                    accountConstraint: {
                      __kind: "Pubkey",
                      fields: [[sourceTokenAccount]],
                    },
                    owner: null,
                  },
                  {
                    accountIndex: 2,
                    accountConstraint: {
                      __kind: "Pubkey",
                      fields: [[allowedDestinationTokenAccount]],
                    },
                    owner: null,
                  },
                ],
                dataConstraints: [],
              },
            ],
            spendingLimits: [],
          },
        ],
      };

    const settingsTransactionIndex = 1n;
    let signature = await smartAccount.rpc.createSettingsTransaction({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex: settingsTransactionIndex,
      creator: members.proposer.publicKey,
      actions: [
        {
          __kind: "PolicyCreate",
          seed: policySeed,
          policyCreationPayload,
          signers: [
            {
              key: members.voter.publicKey,
              permissions: { mask: 7 },
            },
          ],
          threshold: 1,
          timeLock: 0,
          startTimestamp: null,
          expirationArgs: null,
        },
      ],
      programId,
    });
    await connection.confirmTransaction(signature);
    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex: settingsTransactionIndex,
      creator: members.proposer,
      programId,
    });
    await connection.confirmTransaction(signature);
    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda,
      transactionIndex: settingsTransactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);
    signature = await smartAccount.rpc.executeSettingsTransaction({
      connection,
      feePayer: members.almighty,
      settingsPda,
      transactionIndex: settingsTransactionIndex,
      signer: members.almighty,
      rentPayer: members.almighty,
      policies: [policyPda],
      programId,
    });
    await connection.confirmTransaction(signature);

    const {
      context: { slot },
      value: { blockhash },
    } = await connection.getLatestBlockhashAndContext("finalized");
    const [createLookupTable1, lookupTable1] =
      web3.AddressLookupTableProgram.createLookupTable({
        authority: members.voter.publicKey,
        payer: members.voter.publicKey,
        recentSlot: slot,
      });
    const [createLookupTable2, lookupTable2] =
      web3.AddressLookupTableProgram.createLookupTable({
        authority: members.proposer.publicKey,
        payer: members.proposer.publicKey,
        recentSlot: slot,
      });
    const extendLookupTable1 = web3.AddressLookupTableProgram.extendLookupTable(
      {
        authority: members.voter.publicKey,
        payer: members.voter.publicKey,
        lookupTable: lookupTable1,
        addresses: [sourceTokenAccount, allowedDestinationTokenAccount],
      }
    );
    const extendLookupTable2 = web3.AddressLookupTableProgram.extendLookupTable(
      {
        authority: members.proposer.publicKey,
        payer: members.proposer.publicKey,
        lookupTable: lookupTable2,
        addresses: [attackerTokenAccount],
      }
    );
    const createLookupTablesTransaction = new web3.VersionedTransaction(
      new web3.TransactionMessage({
        payerKey: members.voter.publicKey,
        recentBlockhash: blockhash,
        instructions: [
          createLookupTable1,
          extendLookupTable1,
          createLookupTable2,
          extendLookupTable2,
        ],
      }).compileToV0Message()
    );
    createLookupTablesTransaction.sign([members.voter, members.proposer]);
    signature = await connection.sendRawTransaction(
      createLookupTablesTransaction.serialize()
    );
    await connection.confirmTransaction(signature);

    const transferInstruction = createTransferInstruction(
      sourceTokenAccount,
      attackerTokenAccount,
      sourceSmartAccountPda,
      500_000_000n
    );
    const [transactionMessageBytes] =
      smartAccount.types.transactionMessageBeet.serialize({
        numSigners: 1,
        numWritableSigners: 1,
        numWritableNonSigners: 0,
        accountKeys: [sourceSmartAccountPda, TOKEN_PROGRAM_ID],
        instructions: [
          {
            programIdIndex: 1,
            // Canonical order is static, all writable lookups, all readonly lookups:
            // [sourceSmartAccountPda, TOKEN_PROGRAM_ID, source, attacker, allowed].
            accountIndexes: [2, 3, 0],
            data: Array.from(transferInstruction.data),
          },
        ],
        addressTableLookups: [
          {
            accountKey: lookupTable1,
            writableIndexes: [0],
            readonlyIndexes: [1],
          },
          {
            accountKey: lookupTable2,
            writableIndexes: [0],
            readonlyIndexes: [],
          },
        ],
      });
    const policyPayload: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "AsyncTransaction",
            fields: [
              {
                accountIndex: 0,
                ephemeralSigners: 0,
                transactionMessage: transactionMessageBytes,
                memo: null,
              },
            ],
          },
        },
      ],
    };

    const policyTransactionIndex = 1n;
    signature = await smartAccount.rpc.createPolicyTransaction({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      accountIndex: 0,
      transactionIndex: policyTransactionIndex,
      creator: members.voter.publicKey,
      policyPayload,
      programId,
    });
    await connection.confirmTransaction(signature);
    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.voter,
      settingsPda: policyPda,
      transactionIndex: policyTransactionIndex,
      creator: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);
    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda: policyPda,
      transactionIndex: policyTransactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);

    const sourceBalanceBefore = await connection.getTokenAccountBalance(
      sourceTokenAccount
    );
    const attackerBalanceBefore = await connection.getTokenAccountBalance(
      attackerTokenAccount
    );
    const rejectedRemainingAccounts: AccountMeta[] = [
      { pubkey: noopProgramId, isWritable: false, isSigner: false },
      { pubkey: lookupTable1, isWritable: false, isSigner: false },
      { pubkey: lookupTable2, isWritable: false, isSigner: false },
      { pubkey: sourceSmartAccountPda, isWritable: true, isSigner: false },
      { pubkey: TOKEN_PROGRAM_ID, isWritable: false, isSigner: false },
      { pubkey: sourceTokenAccount, isWritable: true, isSigner: false },
      {
        pubkey: allowedDestinationTokenAccount,
        isWritable: false,
        isSigner: false,
      },
      { pubkey: attackerTokenAccount, isWritable: true, isSigner: false },
    ];

    await assert.rejects(
      smartAccount.rpc.executePolicyTransaction({
        connection,
        feePayer: members.voter,
        policy: policyPda,
        transactionIndex: policyTransactionIndex,
        signer: members.voter.publicKey,
        anchorRemainingAccounts: rejectedRemainingAccounts,
        programId,
      }),
      (error: Error) =>
        error.name === "ProgramInteractionAccountConstraintViolated"
    );

    const sourceBalanceAfter = await connection.getTokenAccountBalance(
      sourceTokenAccount
    );
    const attackerBalanceAfter = await connection.getTokenAccountBalance(
      attackerTokenAccount
    );
    assert.strictEqual(
      sourceBalanceAfter.value.amount,
      sourceBalanceBefore.value.amount
    );
    assert.strictEqual(
      attackerBalanceAfter.value.amount,
      attackerBalanceBefore.value.amount
    );

    const [hookTransactionMessageBytes] =
      smartAccount.types.transactionMessageBeet.serialize({
        numSigners: 1,
        numWritableSigners: 1,
        numWritableNonSigners: 0,
        accountKeys: [sourceSmartAccountPda, TOKEN_PROGRAM_ID, noopProgramId],
        instructions: [
          {
            programIdIndex: 2,
            accountIndexes: [3, 4, 5],
            data: [],
          },
        ],
        addressTableLookups: [
          {
            accountKey: lookupTable1,
            writableIndexes: [0],
            readonlyIndexes: [1],
          },
          {
            accountKey: lookupTable2,
            writableIndexes: [0],
            readonlyIndexes: [],
          },
        ],
      });
    const hookPolicyPayload: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([1]),
          transactionPayload: {
            __kind: "AsyncTransaction",
            fields: [
              {
                accountIndex: 0,
                ephemeralSigners: 0,
                transactionMessage: hookTransactionMessageBytes,
                memo: null,
              },
            ],
          },
        },
      ],
    };
    const hookPolicyTransactionIndex = 2n;

    signature = await smartAccount.rpc.createPolicyTransaction({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      accountIndex: 0,
      transactionIndex: hookPolicyTransactionIndex,
      creator: members.voter.publicKey,
      policyPayload: hookPolicyPayload,
      programId,
    });
    await connection.confirmTransaction(signature);
    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.voter,
      settingsPda: policyPda,
      transactionIndex: hookPolicyTransactionIndex,
      creator: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);
    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda: policyPda,
      transactionIndex: hookPolicyTransactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);

    const hookRemainingAccounts: AccountMeta[] = [
      { pubkey: noopProgramId, isWritable: false, isSigner: false },
      { pubkey: lookupTable1, isWritable: false, isSigner: false },
      { pubkey: lookupTable2, isWritable: false, isSigner: false },
      { pubkey: sourceSmartAccountPda, isWritable: true, isSigner: false },
      { pubkey: TOKEN_PROGRAM_ID, isWritable: false, isSigner: false },
      { pubkey: noopProgramId, isWritable: false, isSigner: false },
      { pubkey: sourceTokenAccount, isWritable: true, isSigner: false },
      {
        pubkey: allowedDestinationTokenAccount,
        isWritable: false,
        isSigner: false,
      },
      { pubkey: attackerTokenAccount, isWritable: true, isSigner: false },
    ];
    signature = await smartAccount.rpc.executePolicyTransaction({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      transactionIndex: hookPolicyTransactionIndex,
      signer: members.voter.publicKey,
      anchorRemainingAccounts: hookRemainingAccounts,
      programId,
    });
    await connection.confirmTransaction(signature);

    const executedTransaction = await connection.getParsedTransaction(
      signature,
      {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      }
    );
    const hookInstruction = executedTransaction?.meta?.innerInstructions
      ?.flatMap(({ instructions }) => instructions)
      .find(
        (instruction) =>
          "programId" in instruction &&
          instruction.programId.equals(noopProgramId) &&
          "accounts" in instruction &&
          instruction.accounts.length >= 6
      );
    assert.ok(hookInstruction && "accounts" in hookInstruction);
    assert.deepStrictEqual(
      hookInstruction.accounts.slice(-6).map((account) => account.toBase58()),
      [
        sourceSmartAccountPda,
        TOKEN_PROGRAM_ID,
        noopProgramId,
        sourceTokenAccount,
        attackerTokenAccount,
        allowedDestinationTokenAccount,
      ].map((account) => account.toBase58())
    );
  });

  it("Program Interaction Policy with pre/post hooks", async () => {
    // Create new autonomous smart account with 1/1 threshold for easy testing
    const settingsPda = (
      await createAutonomousMultisig({
        connection,
        members,
        threshold: 1,
        timeLock: 0,
        programId,
      })
    )[0];

    let [sourceSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 0,
      programId,
    });

    let [destinationSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 1,
      programId,
    });

    let [mint, _mintDecimals] = await createMintAndTransferTo(
      connection,
      members.voter,
      sourceSmartAccountPda,
      1_500_000_000
    );

    let sourceTokenAccount = await getAssociatedTokenAddressSync(
      mint,
      sourceSmartAccountPda,
      true
    );

    let destinationTokenAccount = getAssociatedTokenAddressSync(
      mint,
      destinationSmartAccountPda,
      true
    );

    await getOrCreateAssociatedTokenAccount(
      connection,
      members.voter,
      mint,
      destinationSmartAccountPda,
      true
    );

    // Transaction index
    const transactionIndex = BigInt(1);

    // Use seed 1 for the first policy on this smart account
    const policySeed = 1;

    // Create policy creation payload (using Legacy format without pubkeyTable)
    const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
      {
        __kind: "LegacyProgramInteraction",
        fields: [
          {
            accountIndex: 0,
            preHook: {
              numExtraAccounts: 0,
              accountConstraints: [],
              instructionData: new Uint8Array([1, 2, 3]),
              programId: new web3.PublicKey(
                "noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV"
              ),
              passInnerInstructions: false,
            },
            postHook: {
              numExtraAccounts: 1,
              accountConstraints: [],
              instructionData: new Uint8Array([3, 4, 5]),
              programId: new web3.PublicKey(
                "noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV"
              ),
              passInnerInstructions: true,
            },
            instructionsConstraints: [
              {
                programId: TOKEN_PROGRAM_ID,
                dataConstraints: [
                  {
                    dataOffset: 0,
                    // Only allow TokenProgram.Transfer
                    dataValue: { __kind: "U8", fields: [3] },
                    // Only allow TokenProgram.Transfer
                    operator: generated.DataOperator.Equals,
                  },
                ],
                accountConstraints: [],
              },
            ],
            spendingLimits: [],
          },
        ],
      };

    // Create settings transaction with PolicyCreate action
    let signature = await smartAccount.rpc.createSettingsTransaction({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer.publicKey,
      actions: [
        {
          __kind: "PolicyCreate",
          seed: policySeed,
          policyCreationPayload,
          signers: [
            {
              key: members.voter.publicKey,
              permissions: { mask: 7 },
            },
          ],
          threshold: 1,
          timeLock: 0,
          startTimestamp: null,
          expirationArgs: null,
        },
      ],
      programId,
    });
    await connection.confirmTransaction(signature);

    // Create proposal for the transaction
    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer,
      programId,
    });
    await connection.confirmTransaction(signature);

    // Approve the proposal (1/1 threshold)
    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda,
      transactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);

    // Get the policy PDA
    const [policyPda] = smartAccount.getPolicyPda({
      settingsPda,
      policySeed,
      programId,
    });
    // Execute the settings transaction
    signature = await smartAccount.rpc.executeSettingsTransaction({
      connection,
      feePayer: members.almighty,
      settingsPda,
      transactionIndex,
      signer: members.almighty,
      rentPayer: members.almighty,
      policies: [policyPda],
      sendOptions: {
        skipPreflight: true,
      },
      programId,
    });
    await connection.confirmTransaction(signature);

    // Create SPL token transfer instruction
    const tokenTransferIxn = createTransferInstruction(
      sourceTokenAccount, // source token account
      destinationTokenAccount, // destination token account
      sourceSmartAccountPda, // authority
      500_000_000n // amount
    );
    // Make the authority writable to make it compatible with the util function
    tokenTransferIxn.keys[2].isWritable = true;

    // Pre hook accounts
    const postHookAccounts = [
      {
        pubkey: new web3.PublicKey(
          "3DBe6CrgCNQ3ydaTRX8j3WenQRdQxkhj87Hqe2MAwwHx"
        ),
        isWritable: true,
        isSigner: false,
      },
      {
        pubkey: new web3.PublicKey(
          "noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV"
        ),
        isWritable: false,
        isSigner: false,
      },
    ];
    let preHookAccounts = [
      {
        pubkey: new web3.PublicKey(
          "noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV"
        ),
        isWritable: false,
        isSigner: false,
      },
    ];
    let syncPayload =
      utils.instructionsToSynchronousTransactionDetailsV2WithHooks({
        vaultPda: sourceSmartAccountPda,
        members: [members.voter.publicKey],
        preHookAccounts: preHookAccounts,
        postHookAccounts: postHookAccounts,
        transaction_instructions: [tokenTransferIxn],
      });

    let syncPolicyPayload: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: 0,
                instructions: syncPayload.instructions,
              },
            ],
          },
        },
      ],
    };

    // Execute the policy payload
    signature = await smartAccount.rpc.executePolicyPayloadSync({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      accountIndex: 0,
      numSigners: 1,
      policyPayload: syncPolicyPayload,
      instruction_accounts: syncPayload.accounts,
      signers: [members.voter],
      programId,
    });
    await connection.confirmTransaction(signature);

    // Check the balances & policy state
    let sourceBalance = await connection.getTokenAccountBalance(
      sourceTokenAccount
    );
    let destinationBalance = await connection.getTokenAccountBalance(
      destinationTokenAccount
    );
    assert.strictEqual(sourceBalance.value.amount, "1000000000");
    assert.strictEqual(destinationBalance.value.amount, "500000000");
    // Log signature
    console.log("signature", signature);
  });

  it("Program Interaction Policy with compiled format (V2)", async () => {
    // Create new autonomous smart account with 1/1 threshold for easy testing
    const settingsPda = (
      await createAutonomousMultisig({
        connection,
        members,
        threshold: 1,
        timeLock: 0,
        programId,
      })
    )[0];

    let [sourceSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 0,
      programId,
    });

    let [destinationSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 1,
      programId,
    });

    let [mint, _mintDecimals] = await createMintAndTransferTo(
      connection,
      members.voter,
      sourceSmartAccountPda,
      1_500_000_000
    );

    let sourceTokenAccount = await getAssociatedTokenAddressSync(
      mint,
      sourceSmartAccountPda,
      true
    );

    let destinationTokenAccount = getAssociatedTokenAddressSync(
      mint,
      destinationSmartAccountPda,
      true
    );

    await getOrCreateAssociatedTokenAccount(
      connection,
      members.voter,
      mint,
      destinationSmartAccountPda,
      true
    );

    // Transaction index
    const transactionIndex = BigInt(1);

    // Use seed 1 for the first policy on this smart account
    const policySeed = 1;

    const noopProgramId = new web3.PublicKey(
      "noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV"
    );

    // pubkeyTable: index 0 = Token Program, index 1 = Noop Program (for hooks)
    const pubkeyTable = [TOKEN_PROGRAM_ID, noopProgramId];

    const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
      {
        __kind: "ProgramInteraction",
        fields: [
          {
            accountIndex: 0,
            pubkeyTable,
            preHook: {
              numExtraAccounts: 0,
              accountConstraints: [],
              instructionData: [1, 2, 3],
              programIdIndex: 1, // noop
              passInnerInstructions: false,
            },
            postHook: {
              numExtraAccounts: 1,
              accountConstraints: [],
              instructionData: [3, 4, 5],
              programIdIndex: 1, // noop
              passInnerInstructions: true,
            },
            instructionsConstraints: [
              {
                programIdIndex: 0, // Token Program
                dataConstraints: [
                  {
                    dataOffset: 0,
                    dataValue: { __kind: "U8", fields: [3] }, // Transfer discriminator
                    operator: generated.DataOperator.Equals,
                  },
                ],
                accountConstraints: [],
              },
            ],
            spendingLimits: [],
          },
        ],
      };

    // Create settings transaction with PolicyCreate action
    let signature = await smartAccount.rpc.createSettingsTransaction({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer.publicKey,
      actions: [
        {
          __kind: "PolicyCreate",
          seed: policySeed,
          policyCreationPayload,
          signers: [
            {
              key: members.voter.publicKey,
              permissions: { mask: 7 },
            },
          ],
          threshold: 1,
          timeLock: 0,
          startTimestamp: null,
          expirationArgs: null,
        },
      ],
      programId,
    });
    await connection.confirmTransaction(signature);

    // Create proposal for the transaction
    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer,
      programId,
    });
    await connection.confirmTransaction(signature);

    // Approve the proposal (1/1 threshold)
    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda,
      transactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);

    // Get the policy PDA
    const [policyPda] = smartAccount.getPolicyPda({
      settingsPda,
      policySeed,
      programId,
    });

    // Execute the settings transaction
    console.log("Executing settings transaction to create policy (Compiled)...");
    console.log("Policy PDA:", policyPda.toBase58());
    try {
      signature = await smartAccount.rpc.executeSettingsTransaction({
        connection,
        feePayer: members.almighty,
        settingsPda,
        transactionIndex,
        signer: members.almighty,
        rentPayer: members.almighty,
        policies: [policyPda],
        programId,
      });
      await connection.confirmTransaction(signature);
      console.log("Settings transaction executed:", signature);
    } catch (e) {
      console.error("Settings transaction error:", e);
      throw e;
    }

    // Verify policy was created and indices were expanded to full Pubkeys
    const policyAccount = await Policy.fromAccountAddress(connection, policyPda);
    assert.strictEqual(policyAccount.settings.toString(), settingsPda.toString());
    assert.strictEqual(policyAccount.threshold, 1);
    assert.strictEqual(policyAccount.timeLock, 0);

    const policyState = policyAccount.policyState;
    assert.strictEqual(policyState.__kind, "ProgramInteraction");
    const programInteractionPolicy = policyState
      .fields[0] as smartAccount.generated.ProgramInteractionPolicy;

    assert.strictEqual(programInteractionPolicy.accountIndex, 0);

    // Verify programIdIndex 0 -> TOKEN_PROGRAM_ID
    assert.strictEqual(programInteractionPolicy.instructionsConstraints.length, 1);
    const instructionConstraint = programInteractionPolicy.instructionsConstraints[0];
    assert.strictEqual(
      instructionConstraint.programId.toString(),
      TOKEN_PROGRAM_ID.toString()
    );

    assert.strictEqual(instructionConstraint.dataConstraints.length, 1);
    assert.strictEqual(instructionConstraint.dataConstraints[0].dataOffset.toString(), "0");
    assert.strictEqual(instructionConstraint.dataConstraints[0].dataValue.__kind, "U8");

    // Verify programIdIndex 1 -> noopProgramId for hooks
    assert.ok(programInteractionPolicy.preHook !== null, "preHook should exist");
    assert.strictEqual(
      programInteractionPolicy.preHook!.programId.toString(),
      noopProgramId.toString()
    );
    assert.deepStrictEqual(
      Array.from(programInteractionPolicy.preHook!.instructionData),
      [1, 2, 3]
    );
    assert.strictEqual(programInteractionPolicy.preHook!.passInnerInstructions, false);

    assert.ok(programInteractionPolicy.postHook !== null, "postHook should exist");
    assert.strictEqual(
      programInteractionPolicy.postHook!.programId.toString(),
      noopProgramId.toString()
    );
    assert.deepStrictEqual(
      Array.from(programInteractionPolicy.postHook!.instructionData),
      [3, 4, 5]
    );
    assert.strictEqual(programInteractionPolicy.postHook!.passInnerInstructions, true);
    assert.strictEqual(programInteractionPolicy.postHook!.numExtraAccounts, 1);

    const tokenTransferIxn = createTransferInstruction(
      sourceTokenAccount,
      destinationTokenAccount,
      sourceSmartAccountPda,
      500_000_000n
    );
    tokenTransferIxn.keys[2].isWritable = true;

    const postHookAccounts = [
      {
        pubkey: new web3.PublicKey(
          "3DBe6CrgCNQ3ydaTRX8j3WenQRdQxkhj87Hqe2MAwwHx"
        ),
        isWritable: true,
        isSigner: false,
      },
      {
        pubkey: noopProgramId,
        isWritable: false,
        isSigner: false,
      },
    ];
    let preHookAccounts = [
      {
        pubkey: noopProgramId,
        isWritable: false,
        isSigner: false,
      },
    ];
    let syncPayload =
      utils.instructionsToSynchronousTransactionDetailsV2WithHooks({
        vaultPda: sourceSmartAccountPda,
        members: [members.voter.publicKey],
        preHookAccounts: preHookAccounts,
        postHookAccounts: postHookAccounts,
        transaction_instructions: [tokenTransferIxn],
      });

    let syncPolicyPayload: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: 0,
                instructions: syncPayload.instructions,
              },
            ],
          },
        },
      ],
    };

    signature = await smartAccount.rpc.executePolicyPayloadSync({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      accountIndex: 0,
      numSigners: 1,
      policyPayload: syncPolicyPayload,
      instruction_accounts: syncPayload.accounts,
      signers: [members.voter],
      programId,
    });
    await connection.confirmTransaction(signature);

    let sourceBalance = await connection.getTokenAccountBalance(
      sourceTokenAccount
    );
    let destinationBalance = await connection.getTokenAccountBalance(
      destinationTokenAccount
    );
    assert.strictEqual(sourceBalance.value.amount, "1000000000");
    assert.strictEqual(destinationBalance.value.amount, "500000000");
    console.log("signature (pubkeyTable)", signature);
  });

  it("Program Interaction Policy with builtin indices (no pubkeyTable)", async () => {
    // Builtin indices: 240=System, 241=Token, 242=ATA, 243=Token-2022, 244=USDC, 245=wSOL
    const BUILTIN_TOKEN_PROGRAM_INDEX = 241;

    const settingsPda = (
      await createAutonomousMultisig({
        connection,
        members,
        threshold: 1,
        timeLock: 0,
        programId,
      })
    )[0];

    let [sourceSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 0,
      programId,
    });

    let [destinationSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 1,
      programId,
    });

    let [mint, _mintDecimals] = await createMintAndTransferTo(
      connection,
      members.voter,
      sourceSmartAccountPda,
      1_500_000_000
    );

    let sourceTokenAccount = await getAssociatedTokenAddressSync(
      mint,
      sourceSmartAccountPda,
      true
    );

    let destinationTokenAccount = getAssociatedTokenAddressSync(
      mint,
      destinationSmartAccountPda,
      true
    );

    await getOrCreateAssociatedTokenAccount(
      connection,
      members.voter,
      mint,
      destinationSmartAccountPda,
      true
    );

    // Transaction index
    const transactionIndex = BigInt(1);

    // Use seed 1 for the first policy on this smart account
    const policySeed = 1;

    // Create policy creation payload using BUILTIN indices
    // pubkeyTable is EMPTY - we only use builtin indices
    const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
      {
        __kind: "ProgramInteraction",
        fields: [
          {
            accountIndex: 0,
            pubkeyTable: [],
            preHook: null,
            postHook: null,
            instructionsConstraints: [
              {
                programIdIndex: BUILTIN_TOKEN_PROGRAM_INDEX,
                dataConstraints: [
                  {
                    dataOffset: 0,
                    dataValue: { __kind: "U8", fields: [3] }, // Transfer discriminator
                    operator: generated.DataOperator.Equals,
                  },
                ],
                accountConstraints: [],
              },
            ],
            spendingLimits: [],
          },
        ],
      };

    // Create settings transaction with PolicyCreate action
    let signature = await smartAccount.rpc.createSettingsTransaction({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer.publicKey,
      actions: [
        {
          __kind: "PolicyCreate",
          seed: policySeed,
          policyCreationPayload,
          signers: [
            {
              key: members.voter.publicKey,
              permissions: { mask: 7 },
            },
          ],
          threshold: 1,
          timeLock: 0,
          startTimestamp: null,
          expirationArgs: null,
        },
      ],
      programId,
    });
    await connection.confirmTransaction(signature);

    // Create proposal for the transaction
    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer,
      programId,
    });
    await connection.confirmTransaction(signature);

    // Approve the proposal (1/1 threshold)
    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda,
      transactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);

    // Get the policy PDA
    const [policyPda] = smartAccount.getPolicyPda({
      settingsPda,
      policySeed,
      programId,
    });

    // Execute the settings transaction
    console.log("Executing settings transaction to create policy (builtin indices)...");
    signature = await smartAccount.rpc.executeSettingsTransaction({
      connection,
      feePayer: members.almighty,
      settingsPda,
      transactionIndex,
      signer: members.almighty,
      rentPayer: members.almighty,
      policies: [policyPda],
      programId,
    });
    await connection.confirmTransaction(signature);
    console.log("Settings transaction executed:", signature);

    // Verify builtin index 241 was expanded to TOKEN_PROGRAM_ID
    const policyAccount = await Policy.fromAccountAddress(connection, policyPda);
    assert.strictEqual(policyAccount.settings.toString(), settingsPda.toString());

    const policyState = policyAccount.policyState;
    assert.strictEqual(policyState.__kind, "ProgramInteraction");
    const programInteractionPolicy = policyState
      .fields[0] as smartAccount.generated.ProgramInteractionPolicy;

    assert.strictEqual(programInteractionPolicy.instructionsConstraints.length, 1);
    const instructionConstraint = programInteractionPolicy.instructionsConstraints[0];
    assert.strictEqual(
      instructionConstraint.programId.toString(),
      TOKEN_PROGRAM_ID.toString()
    );

    const tokenTransferIxn = createTransferInstruction(
      sourceTokenAccount,
      destinationTokenAccount,
      sourceSmartAccountPda,
      500_000_000n
    );
    tokenTransferIxn.keys[2].isWritable = true;

    let syncPayload =
      utils.instructionsToSynchronousTransactionDetailsV2({
        vaultPda: sourceSmartAccountPda,
        members: [members.voter.publicKey],
        transaction_instructions: [tokenTransferIxn],
      });

    let syncPolicyPayload: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: 0,
                instructions: syncPayload.instructions,
              },
            ],
          },
        },
      ],
    };

    signature = await smartAccount.rpc.executePolicyPayloadSync({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      accountIndex: 0,
      numSigners: 1,
      policyPayload: syncPolicyPayload,
      instruction_accounts: syncPayload.accounts,
      signers: [members.voter],
      programId,
    });
    await connection.confirmTransaction(signature);

    let sourceBalance = await connection.getTokenAccountBalance(
      sourceTokenAccount
    );
    let destinationBalance = await connection.getTokenAccountBalance(
      destinationTokenAccount
    );
    assert.strictEqual(sourceBalance.value.amount, "1000000000");
    assert.strictEqual(destinationBalance.value.amount, "500000000");
    console.log("signature (builtin indices)", signature);
  });

  it("should allow token transfers without spending limits (unrestricted)", async () => {
    const settingsPda = (
      await createAutonomousMultisig({
        connection,
        members,
        threshold: 1,
        timeLock: 0,
        programId,
      })
    )[0];

    let [sourceSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 0,
      programId,
    });

    let [destinationSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 1,
      programId,
    });

    let [mint, _mintDecimals] = await createMintAndTransferTo(
      connection,
      members.voter,
      sourceSmartAccountPda,
      1_000_000_000
    );

    let sourceTokenAccount = getAssociatedTokenAddressSync(
      mint,
      sourceSmartAccountPda,
      true
    );

    let destinationTokenAccount = getAssociatedTokenAddressSync(
      mint,
      destinationSmartAccountPda,
      true
    );

    await getOrCreateAssociatedTokenAccount(
      connection,
      members.voter,
      mint,
      destinationSmartAccountPda,
      true
    );

    const policySeed = 1;
    const transactionIndex = BigInt(1);

    const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
      {
        __kind: "LegacyProgramInteraction",
        fields: [
          {
            accountIndex: 0,
            preHook: null,
            postHook: null,
            instructionsConstraints: [
              {
                programId: TOKEN_PROGRAM_ID,
                dataConstraints: [
                  {
                    dataOffset: 0,
                    dataValue: { __kind: "U8", fields: [3] }, // Transfer
                    operator: generated.DataOperator.Equals,
                  },
                ],
                accountConstraints: [],
              },
            ],
            spendingLimits: [],
          },
        ],
      };

    const [policyPda] = smartAccount.getPolicyPda({
      settingsPda,
      policySeed,
      programId,
    });

    let signature = await smartAccount.rpc.createSettingsTransaction({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer.publicKey,
      actions: [
        {
          __kind: "PolicyCreate",
          seed: policySeed,
          policyCreationPayload,
          signers: [
            {
              key: members.voter.publicKey,
              permissions: { mask: 7 },
            },
          ],
          threshold: 1,
          timeLock: 0,
          startTimestamp: null,
          expirationArgs: null,
        },
      ],
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer,
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda,
      transactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.executeSettingsTransaction({
      connection,
      feePayer: members.almighty,
      settingsPda,
      transactionIndex,
      signer: members.almighty,
      rentPayer: members.almighty,
      policies: [policyPda],
      programId,
    });
    await connection.confirmTransaction(signature);

    const tokenTransferIxn = createTransferInstruction(
      sourceTokenAccount,
      destinationTokenAccount,
      sourceSmartAccountPda,
      100_000_000n
    );
    tokenTransferIxn.keys[2].isWritable = true;

    let syncPayload = utils.instructionsToSynchronousTransactionDetailsV2({
      vaultPda: sourceSmartAccountPda,
      members: [members.voter.publicKey],
      transaction_instructions: [tokenTransferIxn],
    });

    let syncPolicyPayload: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: 0,
                instructions: syncPayload.instructions,
              },
            ],
          },
        },
      ],
    };

    signature = await smartAccount.rpc.executePolicyPayloadSync({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      accountIndex: 0,
      numSigners: 1,
      policyPayload: syncPolicyPayload,
      instruction_accounts: syncPayload.accounts,
      signers: [members.voter],
      programId,
    });
    await connection.confirmTransaction(signature);

    const destAccount = await getAccount(connection, destinationTokenAccount);
    assert.strictEqual(destAccount.amount, 100_000_000n);
  });

  it("should enforce spending limit correctly with balance tracking", async () => {
    const settingsPda = (
      await createAutonomousMultisig({
        connection,
        members,
        threshold: 1,
        timeLock: 0,
        programId,
      })
    )[0];

    let [sourceSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 0,
      programId,
    });

    let [destinationSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 1,
      programId,
    });

    let [mint, _mintDecimals] = await createMintAndTransferTo(
      connection,
      members.voter,
      sourceSmartAccountPda,
      1_000_000_000
    );

    let sourceTokenAccount = getAssociatedTokenAddressSync(
      mint,
      sourceSmartAccountPda,
      true
    );

    let destinationTokenAccount = getAssociatedTokenAddressSync(
      mint,
      destinationSmartAccountPda,
      true
    );

    await getOrCreateAssociatedTokenAccount(
      connection,
      members.voter,
      mint,
      destinationSmartAccountPda,
      true
    );

    const policySeed = 1;
    const transactionIndex = BigInt(1);

    const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
      {
        __kind: "LegacyProgramInteraction",
        fields: [
          {
            accountIndex: 0,
            preHook: null,
            postHook: null,
            instructionsConstraints: [
              {
                programId: TOKEN_PROGRAM_ID,
                dataConstraints: [
                  {
                    dataOffset: 0,
                    dataValue: { __kind: "U8", fields: [3] },
                    operator: generated.DataOperator.Equals,
                  },
                ],
                accountConstraints: [],
              },
            ],
            spendingLimits: [
              {
                mint,
                timeConstraints: {
                  period: { __kind: "Daily" },
                  start: 0,
                  expiration: null,
                },
                quantityConstraints: {
                  maxPerPeriod: 200_000_000,
                },
              },
            ],
          },
        ],
      };

    const [policyPda] = smartAccount.getPolicyPda({
      settingsPda,
      policySeed,
      programId,
    });

    let signature = await smartAccount.rpc.createSettingsTransaction({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer.publicKey,
      actions: [
        {
          __kind: "PolicyCreate",
          seed: policySeed,
          policyCreationPayload,
          signers: [
            {
              key: members.voter.publicKey,
              permissions: { mask: 7 },
            },
          ],
          threshold: 1,
          timeLock: 0,
          startTimestamp: null,
          expirationArgs: null,
        },
      ],
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer,
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda,
      transactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.executeSettingsTransaction({
      connection,
      feePayer: members.almighty,
      settingsPda,
      transactionIndex,
      signer: members.almighty,
      rentPayer: members.almighty,
      policies: [policyPda],
      programId,
    });
    await connection.confirmTransaction(signature);

    const tokenTransferIxn1 = createTransferInstruction(
      sourceTokenAccount,
      destinationTokenAccount,
      sourceSmartAccountPda,
      150_000_000n
    );
    tokenTransferIxn1.keys[2].isWritable = true;

    let syncPayload1 = utils.instructionsToSynchronousTransactionDetailsV2({
      vaultPda: sourceSmartAccountPda,
      members: [members.voter.publicKey],
      transaction_instructions: [tokenTransferIxn1],
    });

    let syncPolicyPayload1: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: 0,
                instructions: syncPayload1.instructions,
              },
            ],
          },
        },
      ],
    };

    signature = await smartAccount.rpc.executePolicyPayloadSync({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      accountIndex: 0,
      numSigners: 1,
      policyPayload: syncPolicyPayload1,
      instruction_accounts: syncPayload1.accounts,
      signers: [members.voter],
      programId,
    });
    await connection.confirmTransaction(signature);

    const tokenTransferIxn2 = createTransferInstruction(
      sourceTokenAccount,
      destinationTokenAccount,
      sourceSmartAccountPda,
      100_000_000n
    );
    tokenTransferIxn2.keys[2].isWritable = true;

    let syncPayload2 = utils.instructionsToSynchronousTransactionDetailsV2({
      vaultPda: sourceSmartAccountPda,
      members: [members.voter.publicKey],
      transaction_instructions: [tokenTransferIxn2],
    });

    let syncPolicyPayload2: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: 0,
                instructions: syncPayload2.instructions,
              },
            ],
          },
        },
      ],
    };

    await assert.rejects(
      smartAccount.rpc.executePolicyPayloadSync({
        connection,
        feePayer: members.voter,
        policy: policyPda,
        accountIndex: 0,
        numSigners: 1,
        policyPayload: syncPolicyPayload2,
        instruction_accounts: syncPayload2.accounts,
        signers: [members.voter],
        programId,
      }),
      (err: any) => {
        assert.ok(
          err.toString().includes("ProgramInteractionInsufficientTokenAllowance"),
          `Expected ProgramInteractionInsufficientTokenAllowance error, got: ${err}`
        );
        return true;
      }
    );

    const tokenTransferIxn3 = createTransferInstruction(
      sourceTokenAccount,
      destinationTokenAccount,
      sourceSmartAccountPda,
      50_000_000n
    );
    tokenTransferIxn3.keys[2].isWritable = true;

    let syncPayload3 = utils.instructionsToSynchronousTransactionDetailsV2({
      vaultPda: sourceSmartAccountPda,
      members: [members.voter.publicKey],
      transaction_instructions: [tokenTransferIxn3],
    });

    let syncPolicyPayload3: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: 0,
                instructions: syncPayload3.instructions,
              },
            ],
          },
        },
      ],
    };

    signature = await smartAccount.rpc.executePolicyPayloadSync({
      connection,
      feePayer: members.voter,
      policy: policyPda,
      accountIndex: 0,
      numSigners: 1,
      policyPayload: syncPolicyPayload3,
      instruction_accounts: syncPayload3.accounts,
      signers: [members.voter],
      programId,
    });
    await connection.confirmTransaction(signature);

    let sourceBalance = await connection.getTokenAccountBalance(sourceTokenAccount);
    let destinationBalance = await connection.getTokenAccountBalance(destinationTokenAccount);
    assert.strictEqual(sourceBalance.value.amount, "800000000");
    assert.strictEqual(destinationBalance.value.amount, "200000000");
  });

  it("should reject transfer of token not in spending limits whitelist", async () => {
    const settingsPda = (
      await createAutonomousMultisig({
        connection,
        members,
        threshold: 1,
        timeLock: 0,
        programId,
      })
    )[0];

    let [sourceSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 0,
      programId,
    });

    let [destinationSmartAccountPda] = await getSmartAccountPda({
      settingsPda,
      accountIndex: 1,
      programId,
    });

    let [mintA, _mintADecimals] = await createMintAndTransferTo(
      connection,
      members.voter,
      sourceSmartAccountPda,
      1_000_000_000
    );

    let [mintB, _mintBDecimals] = await createMintAndTransferTo(
      connection,
      members.voter,
      sourceSmartAccountPda,
      1_000_000_000
    );

    let sourceTokenAccountB = getAssociatedTokenAddressSync(
      mintB,
      sourceSmartAccountPda,
      true
    );

    let destinationTokenAccountB = getAssociatedTokenAddressSync(
      mintB,
      destinationSmartAccountPda,
      true
    );

    await getOrCreateAssociatedTokenAccount(
      connection,
      members.voter,
      mintB,
      destinationSmartAccountPda,
      true
    );

    const policySeed = 1;
    const transactionIndex = BigInt(1);

    const policyCreationPayload: smartAccount.generated.PolicyCreationPayload =
      {
        __kind: "LegacyProgramInteraction",
        fields: [
          {
            accountIndex: 0,
            preHook: null,
            postHook: null,
            instructionsConstraints: [
              {
                programId: TOKEN_PROGRAM_ID,
                dataConstraints: [
                  {
                    dataOffset: 0,
                    dataValue: { __kind: "U8", fields: [3] }, // Transfer
                    operator: generated.DataOperator.Equals,
                  },
                ],
                accountConstraints: [],
              },
            ],
            spendingLimits: [
              {
                mint: mintA,
                timeConstraints: {
                  period: { __kind: "Daily" },
                  start: 0,
                  expiration: null,
                },
                quantityConstraints: {
                  maxPerPeriod: 500_000_000,
                },
              },
            ],
          },
        ],
      };

    const [policyPda] = smartAccount.getPolicyPda({
      settingsPda,
      policySeed,
      programId,
    });

    let signature = await smartAccount.rpc.createSettingsTransaction({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer.publicKey,
      actions: [
        {
          __kind: "PolicyCreate",
          seed: policySeed,
          policyCreationPayload,
          signers: [
            {
              key: members.voter.publicKey,
              permissions: { mask: 7 },
            },
          ],
          threshold: 1,
          timeLock: 0,
          startTimestamp: null,
          expirationArgs: null,
        },
      ],
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.createProposal({
      connection,
      feePayer: members.proposer,
      settingsPda,
      transactionIndex,
      creator: members.proposer,
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.approveProposal({
      connection,
      feePayer: members.voter,
      settingsPda,
      transactionIndex,
      signer: members.voter,
      programId,
    });
    await connection.confirmTransaction(signature);

    signature = await smartAccount.rpc.executeSettingsTransaction({
      connection,
      feePayer: members.almighty,
      settingsPda,
      transactionIndex,
      signer: members.almighty,
      rentPayer: members.almighty,
      policies: [policyPda],
      programId,
    });
    await connection.confirmTransaction(signature);

    const tokenTransferIxn = createTransferInstruction(
      sourceTokenAccountB,
      destinationTokenAccountB,
      sourceSmartAccountPda,
      100_000_000n
    );
    tokenTransferIxn.keys[2].isWritable = true;

    let syncPayload = utils.instructionsToSynchronousTransactionDetailsV2({
      vaultPda: sourceSmartAccountPda,
      members: [members.voter.publicKey],
      transaction_instructions: [tokenTransferIxn],
    });

    let syncPolicyPayload: smartAccount.generated.PolicyPayload = {
      __kind: "ProgramInteraction",
      fields: [
        {
          instructionConstraintIndices: new Uint8Array([0]),
          transactionPayload: {
            __kind: "SyncTransaction",
            fields: [
              {
                accountIndex: 0,
                instructions: syncPayload.instructions,
              },
            ],
          },
        },
      ],
    };

    await assert.rejects(
      smartAccount.rpc.executePolicyPayloadSync({
        connection,
        feePayer: members.voter,
        policy: policyPda,
        accountIndex: 0,
        numSigners: 1,
        policyPayload: syncPolicyPayload,
        instruction_accounts: syncPayload.accounts,
        signers: [members.voter],
        programId,
      }),
      (err: any) => {
        assert.ok(
          err.toString().includes("ProgramInteractionModifiedIllegalBalance"),
          `Expected ProgramInteractionModifiedIllegalBalance error, got: ${err}`
        );
        return true;
      }
    );
  });
});
