import bs58 from "bs58";
import {
  Connection,
  Keypair,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { createLiveSender } from "../../src/exec/live-sender.js";
import type { BuiltExitTransaction } from "../../src/exec/jupiter.js";

describe("createLiveSender", () => {
  it("simulates the swap and memo before their mocked sends", async () => {
    const signer = Keypair.fromSeed(new Uint8Array(32).fill(7));
    const rpc = new Connection("https://rpc.example.test");
    const events: string[] = [];
    vi.spyOn(rpc, "simulateTransaction").mockImplementation(async () => {
      events.push("simulate");
      return {
        context: { slot: 1 },
        value: { err: null, logs: [], accounts: null, unitsConsumed: 10, returnData: null },
      };
    });
    vi.spyOn(rpc, "sendRawTransaction").mockImplementation(async () => {
      events.push("send");
      return "mock-signature";
    });
    vi.spyOn(rpc, "confirmTransaction").mockImplementation(async () => {
      events.push("confirm");
      return { context: { slot: 1 }, value: { err: null } };
    });
    vi.spyOn(rpc, "getLatestBlockhash").mockImplementation(async () => {
      events.push("blockhash");
      return {
        blockhash: signer.publicKey.toBase58(),
        lastValidBlockHeight: 100,
      };
    });

    const transaction = new VersionedTransaction(
      new TransactionMessage({
        payerKey: signer.publicKey,
        recentBlockhash: signer.publicKey.toBase58(),
        instructions: [],
      }).compileToV0Message(),
    );
    const built: BuiltExitTransaction = {
      transaction,
      recentBlockhash: signer.publicKey.toBase58(),
      lastValidBlockHeight: 100,
      impactPct: 0,
      slippageBps: 100,
      tradeSizeUsd: 1,
      outAmountRaw: "1000000",
      priceImpactPct: "0",
      computeUnitPriceMicroLamports: "0",
      routeSummary: [],
      evidence: [],
      instructions: [],
      lookupTables: [],
      payer: signer.publicKey,
    };
    const afterSwapConfirmed = vi.fn(async () => undefined);
    const sender = createLiveSender(rpc, signer.publicKey.toBase58());
    const result = await sender(
      built,
      bs58.encode(signer.secretKey),
      "ExitGuard 0.1.0\nmint=test",
      afterSwapConfirmed,
    );

    expect(result.signature).toBe("mock-signature");
    expect(result.memoSignature).toBe("mock-signature");
    expect(events).toEqual([
      "simulate",
      "send",
      "confirm",
      "blockhash",
      "simulate",
      "send",
      "confirm",
    ]);
    expect(afterSwapConfirmed).toHaveBeenCalledOnce();
  });

  it("rejects a wallet secret for a different configured public key before sending", async () => {
    const signer = Keypair.fromSeed(new Uint8Array(32).fill(8));
    const otherSigner = Keypair.fromSeed(new Uint8Array(32).fill(9));
    const rpc = new Connection("https://rpc.example.test");
    const send = vi.spyOn(rpc, "sendRawTransaction");
    const built: BuiltExitTransaction = {
      transaction: new VersionedTransaction(
        new TransactionMessage({
          payerKey: signer.publicKey,
          recentBlockhash: signer.publicKey.toBase58(),
          instructions: [],
        }).compileToV0Message(),
      ),
      recentBlockhash: signer.publicKey.toBase58(),
      lastValidBlockHeight: 100,
      impactPct: 0,
      slippageBps: 100,
      tradeSizeUsd: 1,
      outAmountRaw: "1000000",
      priceImpactPct: "0",
      computeUnitPriceMicroLamports: "0",
      routeSummary: [],
      evidence: [],
      instructions: [],
      lookupTables: [],
      payer: signer.publicKey,
    };
    const sender = createLiveSender(rpc, otherSigner.publicKey.toBase58());
    await expect(sender(
      built,
      bs58.encode(signer.secretKey),
      "memo",
      async () => undefined,
    )).rejects.toThrow("AGENT_WALLET_SECRET does not match AGENT_WALLET_PUBKEY");
    expect(send).not.toHaveBeenCalled();
  });
});
