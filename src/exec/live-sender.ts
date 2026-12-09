import bs58 from "bs58";
import {
  Connection,
  Keypair,
} from "@solana/web3.js";
import type { BuiltExitTransaction } from "./jupiter.js";
import { createMemoOnlyTransaction } from "./jupiter.js";
import type { LiveExitResult } from "./execute.js";
import { MAX_MEMO_BYTES } from "./report.js";

export function createLiveSender(
  connection: Connection,
  expectedWalletPubkey: string,
): (
  built: BuiltExitTransaction,
  secret: string,
  memo: string,
  afterSwapConfirmed: (signature: string) => Promise<void>,
) => Promise<LiveExitResult> {
  return async (built, secret, memo, afterSwapConfirmed) => {
    if (Buffer.byteLength(memo, "utf8") > MAX_MEMO_BYTES) {
      throw new Error("Exit memo exceeds the documented 566-byte Memo program limit");
    }
    let signer: Keypair | undefined;
    let secretBytes: Uint8Array | undefined;
    let confirmedSwapSignature: string | undefined;
    try {
      secretBytes = bs58.decode(secret);
      signer = Keypair.fromSecretKey(secretBytes);
      if (signer.publicKey.toBase58() !== expectedWalletPubkey) {
        throw new Error("AGENT_WALLET_SECRET does not match AGENT_WALLET_PUBKEY");
      }

      const swapSimulation = await connection.simulateTransaction(built.transaction, {
        sigVerify: false,
        replaceRecentBlockhash: true,
      });
      if (swapSimulation.value.err) throw new Error("Swap transaction simulation failed");

      await built.transaction.sign([signer]);
      const signature = await connection.sendRawTransaction(
        built.transaction.serialize(),
        { skipPreflight: false, maxRetries: 3 },
      );
      const swapConfirmation = await connection.confirmTransaction({
        signature,
        blockhash: built.recentBlockhash,
        lastValidBlockHeight: built.lastValidBlockHeight,
      }, "confirmed");
      if (swapConfirmation.value.err) throw new Error("Swap transaction confirmation failed");
      confirmedSwapSignature = signature;
      await afterSwapConfirmed(signature);

      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      const memoTransaction = createMemoOnlyTransaction(
        signer.publicKey,
        blockhash,
        memo,
      );
      const simulation = await connection.simulateTransaction(memoTransaction, {
        sigVerify: false,
        replaceRecentBlockhash: true,
      });
      if (simulation.value.err) throw new Error("Memo transaction simulation failed");
      await memoTransaction.sign([signer]);
      const memoSignature = await connection.sendRawTransaction(
        memoTransaction.serialize(),
        { skipPreflight: false, maxRetries: 3 },
      );
      const memoConfirmation = await connection.confirmTransaction({
        signature: memoSignature,
        blockhash,
        lastValidBlockHeight,
      }, "confirmed");
      if (memoConfirmation.value.err) throw new Error("Memo transaction confirmation failed");
      return { signature, memoSignature };
    } catch (error) {
      if (error instanceof Error && error.message === "AGENT_WALLET_SECRET does not match AGENT_WALLET_PUBKEY") {
        throw error;
      }
      if (error instanceof Error && error.message.includes("AGENT_WALLET_SECRET")) throw error;
      if (confirmedSwapSignature) {
        throw new Error(
          `Swap ${confirmedSwapSignature} confirmed, but post-exit recording or memo failed; inspect report and state before retrying.`,
        );
      }
      throw new Error("Live transaction failed; RPC details and secrets redacted");
    } finally {
      secretBytes?.fill(0);
      signer?.secretKey.fill(0);
    }
  };
}
