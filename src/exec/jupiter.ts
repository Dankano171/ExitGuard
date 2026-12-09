import {
  AddressLookupTableAccount,
  ComputeBudgetInstruction,
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { z } from "zod";
import { evidenced, type Evidence } from "../evidence/evidence.js";
import type { ExecutionConfig } from "./guards.js";
import { MAX_MEMO_BYTES } from "./report.js";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUPITER_BASE_URL = "https://api.jup.ag";
const MAX_COMPUTE_UNITS = 1_400_000;
const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

export function jupiterConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Pick<ExecutionConfig, "jupiterApiKey"> {
  const jupiterApiKey = env.JUPITER_API_KEY?.trim();
  if (!jupiterApiKey) throw new Error("Missing executor configuration: JUPITER_API_KEY");
  return { jupiterApiKey };
}

export function solanaConnectionFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Connection {
  const rpcUrl = env.SOLANA_RPC_URL?.trim();
  if (!rpcUrl) throw new Error("Missing executor configuration: SOLANA_RPC_URL");
  return new Connection(rpcUrl, "confirmed");
}

const routeSchema = z.object({
  swapInfo: z.object({
    label: z.string().optional(),
  }).passthrough(),
}).passthrough();

const quoteSchema = z.object({
  inputMint: z.string(),
  outputMint: z.string(),
  inAmount: z.string(),
  outAmount: z.string(),
  outUsdValue: z.number().finite().nonnegative().optional(),
  priceImpact: z.number().finite(),
  slippageBps: z.number().finite().int().min(0).max(10_000),
  routePlan: z.array(routeSchema),
  router: z.string().min(1),
  transaction: z.unknown().optional(),
  errorCode: z.unknown().optional(),
}).passthrough();

const instructionSchema = z.object({
  programId: z.string(),
  accounts: z.array(z.object({
    pubkey: z.string(),
    isSigner: z.boolean(),
    isWritable: z.boolean(),
  })),
  data: z.string(),
});

const buildSchema = z.object({
  inputMint: z.string(),
  outputMint: z.string(),
  inAmount: z.string(),
  outAmount: z.string(),
  slippageBps: z.number().finite().int().min(0).max(10_000),
  priceImpactPct: z.string(),
  routePlan: z.array(routeSchema),
  computeBudgetInstructions: z.array(instructionSchema),
  setupInstructions: z.array(instructionSchema),
  swapInstruction: instructionSchema,
  cleanupInstruction: instructionSchema.nullable(),
  otherInstructions: z.array(instructionSchema),
  addressesByLookupTableAddress: z.record(z.string(), z.array(z.string())).nullable(),
  computeUnitPrice: z.string().regex(/^\d+$/).optional(),
  blockhashWithMetadata: z.object({
    blockhash: z.array(z.number().int().min(0).max(255)).length(32),
    lastValidBlockHeight: z.number().int().positive(),
  }),
});

export interface ExitQuote {
  mint: string;
  amountRaw: string;
  outAmountRaw: string;
  router: string;
  tradeSizeUsd: number;
  impactPct: number;
  slippageBps: number;
  routeSummary: string[];
  endpoint: string;
  fetchedAt: string;
  evidence: Evidence[];
}

export interface BuiltExitTransaction {
  transaction: VersionedTransaction;
  recentBlockhash: string;
  lastValidBlockHeight: number;
  impactPct: number;
  slippageBps: number;
  tradeSizeUsd: number;
  outAmountRaw: string;
  priceImpactPct: string;
  computeUnitPriceMicroLamports: string;
  routeSummary: string[];
  evidence: Evidence[];
  instructions: TransactionInstruction[];
  lookupTables: AddressLookupTableAccount[];
  payer: PublicKey;
}

export interface TransactionSimulation {
  ok: boolean;
  error: unknown;
  unitsConsumed: number | null;
}

export class TransactionSizeError extends Error {
  constructor(description: string) {
    super(`${description} exceeds Solana's 1232-byte transaction limit`);
    this.name = "TransactionSizeError";
  }
}

export async function quoteExit(
  mint: string,
  amountRaw: string,
  slippageBps: number,
  config: Pick<ExecutionConfig, "jupiterApiKey"> = jupiterConfigFromEnv(),
  fetchImpl: typeof fetch = fetch,
): Promise<ExitQuote> {
  if (!/^[1-9]\d*$/.test(amountRaw)) {
    throw new Error("Exit amount must be a positive integer in the token's smallest unit");
  }
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) {
    throw new Error("Slippage must be an integer from 0 to 10000 basis points");
  }
  const endpoint = "/swap/v2/order";
  const body = await getJupiterJson(endpoint, {
    inputMint: mint,
    outputMint: USDC_MINT,
    amount: amountRaw,
    slippageBps: String(slippageBps),
  }, config.jupiterApiKey, fetchImpl);
  if (
    typeof body === "object" && body !== null && "errorCode" in body &&
    body.errorCode !== undefined && body.errorCode !== null
  ) {
    throw new Error("Jupiter /swap/v2/order returned errorCode; no usable quote was produced");
  }
  const parsed = quoteSchema.safeParse(body);
  if (!parsed.success) throw new Error("Jupiter /swap/v2/order response has an invalid documented shape");
  const quote = parsed.data;
  if (quote.transaction !== undefined && quote.transaction !== null) {
    throw new Error("Jupiter /swap/v2/order returned a transaction for a quote-only request");
  }
  if (quote.inputMint !== mint || quote.outputMint !== USDC_MINT || quote.inAmount !== amountRaw) {
    throw new Error("Jupiter /swap/v2/order returned a quote for different swap parameters");
  }
  if (!/^[1-9]\d*$/.test(quote.outAmount)) {
    throw new Error("Jupiter /swap/v2/order returned an invalid output amount");
  }

  const tradeSizeUsd = quote.outUsdValue ?? Number(quote.outAmount) / 1_000_000;
  if (!Number.isFinite(tradeSizeUsd) || tradeSizeUsd < 0) {
    throw new Error("Jupiter quote did not contain a valid USDC trade value");
  }
  const fetchedAt = new Date().toISOString();
  const paramsWithoutKey = {
    inputMint: mint,
    outputMint: USDC_MINT,
    amount: amountRaw,
    slippageBps: String(slippageBps),
  };
  const context = { endpoint, paramsWithoutKey, fetchedAt };
  const tradeSizeRawValue = quote.outUsdValue ?? quote.outAmount;
  return {
    mint,
    amountRaw,
    outAmountRaw: quote.outAmount,
    router: quote.router,
    tradeSizeUsd,
    impactPct: Math.abs(quote.priceImpact),
    slippageBps: quote.slippageBps,
    routeSummary: quote.routePlan.map((step) => step.swapInfo.label ?? "unlabelled route"),
    endpoint,
    fetchedAt,
    evidence: [
      ...evidenced(
        tradeSizeUsd,
        context,
        tradeSizeRawValue,
        quote.outUsdValue === undefined ? "/outAmount" : "/outUsdValue",
      ).evidence,
      ...evidenced(quote.priceImpact, context, quote.priceImpact, "/priceImpact").evidence,
      ...evidenced(quote.slippageBps, context, quote.slippageBps, "/slippageBps").evidence,
      ...quote.routePlan.map((step, index) =>
        evidenced(step.swapInfo.label ?? "unlabelled route", context, step, `/routePlan/${index}`).evidence[0]!
      ),
    ],
  };
}

export async function buildExitTx(
  quote: ExitQuote,
  userPubkey: string,
  config: Pick<ExecutionConfig, "jupiterApiKey"> &
    Partial<Pick<ExecutionConfig, "maxComputeUnitPriceMicroLamports">> = jupiterConfigFromEnv(),
  fetchImpl: typeof fetch = fetch,
  options: { maxAccounts?: number } = {},
): Promise<BuiltExitTransaction> {
  const maxComputeUnitPrice = config.maxComputeUnitPriceMicroLamports ?? 0;
  if (!Number.isSafeInteger(maxComputeUnitPrice) || maxComputeUnitPrice < 0) {
    throw new Error("Maximum compute unit price must be a non-negative safe integer");
  }
  if (
    options.maxAccounts !== undefined &&
    (!Number.isInteger(options.maxAccounts) || options.maxAccounts < 1 || options.maxAccounts > 64)
  ) {
    throw new Error("Jupiter maxAccounts must be an integer from 1 to 64");
  }
  const endpoint = "/swap/v2/build";
  const requestParams = {
    inputMint: quote.mint,
    outputMint: USDC_MINT,
    amount: quote.amountRaw,
    taker: userPubkey,
    slippageBps: String(quote.slippageBps),
    transactionVersion: "0",
    ...(options.maxAccounts === undefined
      ? {}
      : { maxAccounts: String(options.maxAccounts) }),
  };
  const body = await getJupiterJson(endpoint, requestParams, config.jupiterApiKey, fetchImpl);
  const parsed = buildSchema.safeParse(body);
  if (!parsed.success) throw new Error("Jupiter /swap/v2/build response has an invalid documented shape");
  const build = parsed.data;
  if (
    build.inputMint !== quote.mint ||
    build.outputMint !== USDC_MINT ||
    build.inAmount !== quote.amountRaw
  ) {
    throw new Error("Jupiter /swap/v2/build returned a transaction for different swap parameters");
  }
  if (!/^[1-9]\d*$/.test(build.outAmount)) {
    throw new Error("Jupiter /swap/v2/build returned an invalid output amount");
  }

  const lookupTables = loadLookupTables(build.addressesByLookupTableAddress);
  const computeBudget = clampComputeUnitPrice(
    build.computeBudgetInstructions,
    build.computeUnitPrice,
    maxComputeUnitPrice,
  );
  const routeInstructions = [
    ...computeBudget.instructions,
    ...build.setupInstructions.map(toInstruction),
    toInstruction(build.swapInstruction),
    ...(build.cleanupInstruction ? [toInstruction(build.cleanupInstruction)] : []),
    ...build.otherInstructions.map(toInstruction),
  ];
  const base58Blockhash = bs58.encode(Uint8Array.from(build.blockhashWithMetadata.blockhash));
  const payer = new PublicKey(userPubkey);
  const transaction = makeTransaction(
    payer,
    base58Blockhash,
    routeInstructions,
    lookupTables,
    MAX_COMPUTE_UNITS,
  );
  assertTransactionFits(transaction, "Built exit transaction");

  const rawImpact = Number(build.priceImpactPct);
  if (!Number.isFinite(rawImpact)) throw new Error("Jupiter build response has invalid priceImpactPct");
  const fetchedAt = new Date().toISOString();
  const context = {
    endpoint,
    paramsWithoutKey: {
      inputMint: quote.mint,
      outputMint: USDC_MINT,
      amount: quote.amountRaw,
      taker: userPubkey,
      slippageBps: String(quote.slippageBps),
      ...(options.maxAccounts === undefined
        ? {}
        : { maxAccounts: String(options.maxAccounts) }),
    },
    fetchedAt,
  };
  const builtOutputUsd = Number(build.outAmount) / 1_000_000;
  if (!Number.isFinite(builtOutputUsd) || builtOutputUsd < 0) {
    throw new Error("Jupiter build response has invalid USDC output amount");
  }
  return {
    transaction,
    recentBlockhash: base58Blockhash,
    lastValidBlockHeight: build.blockhashWithMetadata.lastValidBlockHeight,
    impactPct: Math.max(Math.abs(rawImpact * 100), quote.impactPct),
    slippageBps: build.slippageBps,
    tradeSizeUsd: Math.max(quote.tradeSizeUsd, builtOutputUsd),
    outAmountRaw: build.outAmount,
    priceImpactPct: build.priceImpactPct,
    computeUnitPriceMicroLamports: computeBudget.appliedPrice.toString(),
    routeSummary: build.routePlan.map((step) => step.swapInfo.label ?? "unlabelled route"),
    instructions: routeInstructions,
    lookupTables,
    payer,
    evidence: [
      ...evidenced(Math.abs(rawImpact * 100), context, build.priceImpactPct, "/priceImpactPct").evidence,
      ...evidenced(builtOutputUsd, context, build.outAmount, "/outAmount").evidence,
      ...evidenced(build.slippageBps, context, build.slippageBps, "/slippageBps").evidence,
      ...evidenced(
        computeBudget.appliedPrice.toString(),
        context,
        computeBudget.rawValue,
        computeBudget.jsonPointer,
      ).evidence,
      ...evidenced(build.outAmount, context, build.outAmount, "/outAmount").evidence,
      ...build.routePlan.map((step, index) =>
        evidenced(step.swapInfo.label ?? "unlabelled route", context, step, `/routePlan/${index}`).evidence[0]!
      ),
    ],
  };
}

export function finalizeExitTx(
  built: BuiltExitTransaction,
  unitsConsumed: number | null,
): BuiltExitTransaction {
  if (
    unitsConsumed !== null &&
    (!Number.isSafeInteger(unitsConsumed) || unitsConsumed < 0)
  ) {
    throw new Error("Simulation returned an invalid unitsConsumed value");
  }
  const computeUnitLimit = unitsConsumed === null
    ? MAX_COMPUTE_UNITS
    : Math.min(Math.max(1, Math.ceil(unitsConsumed * 1.2)), MAX_COMPUTE_UNITS);
  const transaction = makeTransaction(
    built.payer,
    built.recentBlockhash,
    built.instructions,
    built.lookupTables,
    computeUnitLimit,
  );
  assertTransactionFits(transaction, "Final exit transaction");
  return { ...built, transaction };
}

export function appendMemoInstruction(
  built: BuiltExitTransaction,
  memo: string,
): BuiltExitTransaction {
  if (Buffer.byteLength(memo, "utf8") > MAX_MEMO_BYTES) {
    throw new Error("Exit memo exceeds the documented 566-byte Memo program limit");
  }
  const memoInstruction = new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [],
    data: Buffer.from(memo, "utf8"),
  });
  const instructions = [...built.instructions, memoInstruction];
  const transaction = makeTransaction(
    built.payer,
    built.recentBlockhash,
    instructions,
    built.lookupTables,
    MAX_COMPUTE_UNITS,
  );
  assertTransactionFits(transaction, "Built exit transaction with evidence memo");
  return { ...built, instructions, transaction };
}

export function createMemoOnlyTransaction(
  payer: PublicKey,
  recentBlockhash: string,
  memo: string,
): VersionedTransaction {
  if (Buffer.byteLength(memo, "utf8") > MAX_MEMO_BYTES) {
    throw new Error("Exit memo exceeds the documented 566-byte Memo program limit");
  }
  const transaction = new VersionedTransaction(
    new TransactionMessage({
      payerKey: payer,
      recentBlockhash,
      instructions: [createMemoInstruction(memo)],
    }).compileToV0Message(),
  );
  assertTransactionFits(transaction, "Memo-only transaction");
  return transaction;
}

export function transactionSizeBytes(transaction: VersionedTransaction): number {
  const message = transaction.message;
  if (!("addressTableLookups" in message)) {
    throw new Error("Expected a versioned Solana transaction message");
  }

  const messageBytes =
    1 +
    3 +
    shortVecLength(message.staticAccountKeys.length) +
    message.staticAccountKeys.length * 32 +
    32 +
    shortVecLength(message.compiledInstructions.length) +
    message.compiledInstructions.reduce(
      (total, instruction) =>
        total +
        1 +
        shortVecLength(instruction.accountKeyIndexes.length) +
        instruction.accountKeyIndexes.length +
        shortVecLength(instruction.data.length) +
        instruction.data.length,
      0,
    ) +
    shortVecLength(message.addressTableLookups.length) +
    message.addressTableLookups.reduce(
      (total, lookup) =>
        total +
        32 +
        shortVecLength(lookup.writableIndexes.length) +
        lookup.writableIndexes.length +
        shortVecLength(lookup.readonlyIndexes.length) +
        lookup.readonlyIndexes.length,
      0,
    );
  return shortVecLength(transaction.signatures.length) +
    transaction.signatures.length * 64 +
    messageBytes;
}

export async function simulateTx(
  transaction: VersionedTransaction,
  connection: Connection = solanaConnectionFromEnv(),
): Promise<TransactionSimulation> {
  try {
    const result = await connection.simulateTransaction(transaction, {
      sigVerify: false,
      replaceRecentBlockhash: true,
    });
    return {
      ok: result.value.err === null,
      error: result.value.err,
      unitsConsumed: result.value.unitsConsumed ?? null,
    };
  } catch {
    return { ok: false, error: "RPC simulation request failed", unitsConsumed: null };
  }
}

export async function readMintBalanceRaw(
  connection: Connection,
  walletPubkey: string,
  mint: string,
): Promise<bigint> {
  const accounts = await connection.getParsedTokenAccountsByOwner(
    new PublicKey(walletPubkey),
    { mint: new PublicKey(mint) },
  );
  return accounts.value.reduce((sum, account) => {
    const parsed = account.account.data;
    if (!("parsed" in parsed)) return sum;
    const amount = parsed.parsed.info.tokenAmount.amount;
    return typeof amount === "string" && /^\d+$/.test(amount) ? sum + BigInt(amount) : sum;
  }, 0n);
}

function toInstruction(instruction: z.infer<typeof instructionSchema>): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(instruction.programId),
    keys: instruction.accounts.map((account) => ({
      pubkey: new PublicKey(account.pubkey),
      isSigner: account.isSigner,
      isWritable: account.isWritable,
    })),
    data: Buffer.from(instruction.data, "base64"),
  });
}

function clampComputeUnitPrice(
  rawInstructions: z.infer<typeof instructionSchema>[],
  rawComputeUnitPrice: string | undefined,
  maximum: number,
): {
  instructions: TransactionInstruction[];
  appliedPrice: bigint;
  rawValue: unknown;
  jsonPointer: string;
} {
  const prices: bigint[] = [];
  const preserved: TransactionInstruction[] = [];
  let rawValue: unknown = rawComputeUnitPrice ?? "0";
  let jsonPointer = rawComputeUnitPrice === undefined
    ? "/computeBudgetInstructions"
    : "/computeUnitPrice";

  if (rawComputeUnitPrice !== undefined) prices.push(BigInt(rawComputeUnitPrice));

  for (const [index, raw] of rawInstructions.entries()) {
    const instruction = toInstruction(raw);
    if (!instruction.programId.equals(ComputeBudgetProgram.programId)) {
      preserved.push(instruction);
      continue;
    }

    const instructionType = ComputeBudgetInstruction.decodeInstructionType(instruction);
    if (instructionType === "SetComputeUnitPrice") {
      const { microLamports } =
        ComputeBudgetInstruction.decodeSetComputeUnitPrice(instruction);
      const price = typeof microLamports === "bigint"
        ? microLamports
        : Number.isSafeInteger(microLamports) && microLamports >= 0
          ? BigInt(microLamports)
          : null;
      if (price === null) throw new Error("Jupiter build returned an invalid compute unit price");
      prices.push(price);
      rawValue = raw;
      jsonPointer = `/computeBudgetInstructions/${index}`;
      continue;
    }
    if (instructionType === "SetComputeUnitLimit") continue;
    if (instructionType === "RequestUnits") {
      throw new Error("Jupiter build returned an unsupported legacy compute budget fee instruction");
    }
    preserved.push(instruction);
  }

  const requestedPrice = prices.reduce((maximumPrice, price) =>
    price > maximumPrice ? price : maximumPrice, 0n);
  const appliedPrice = requestedPrice > BigInt(maximum)
    ? BigInt(maximum)
    : requestedPrice;
  return {
    instructions: [
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: appliedPrice }),
      ...preserved,
    ],
    appliedPrice,
    rawValue,
    jsonPointer,
  };
}

function makeTransaction(
  payer: PublicKey,
  recentBlockhash: string,
  instructions: TransactionInstruction[],
  lookupTables: AddressLookupTableAccount[],
  computeUnitLimit: number,
): VersionedTransaction {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnitLimit }),
      ...instructions,
    ],
  }).compileToV0Message(lookupTables);
  return new VersionedTransaction(message);
}

function createMemoInstruction(memo: string): TransactionInstruction {
  return new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [],
    data: Buffer.from(memo, "utf8"),
  });
}

function assertTransactionFits(
  transaction: VersionedTransaction,
  description: string,
): void {
  if (transactionSizeBytes(transaction) > 1232) throw new TransactionSizeError(description);
}

function shortVecLength(value: number): number {
  let remaining = value;
  let length = 1;
  while (remaining >= 0x80) {
    remaining = Math.floor(remaining / 0x80);
    length += 1;
  }
  return length;
}

function loadLookupTables(
  raw: Record<string, string[]> | null,
): AddressLookupTableAccount[] {
  if (!raw) return [];
  return Object.entries(raw).map(([key, addresses]) =>
    new AddressLookupTableAccount({
      key: new PublicKey(key),
      state: {
        deactivationSlot: BigInt("18446744073709551615"),
        lastExtendedSlot: 0,
        lastExtendedSlotStartIndex: 0,
        addresses: addresses.map((address) => new PublicKey(address)),
      },
    })
  );
}

async function getJupiterJson(
  path: string,
  params: Record<string, string>,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  if (!apiKey) throw new Error("Missing executor configuration: JUPITER_API_KEY");
  const url = new URL(path, JUPITER_BASE_URL);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json", "x-api-key": apiKey },
    });
  } catch {
    throw new Error(`Jupiter request failed at ${path}: network error`);
  }
  if (!response.ok) {
    let responseBody: string;
    try {
      responseBody = await response.text();
    } catch {
      responseBody = "[response body unavailable]";
    }
    const safeBody = responseBody.split(apiKey).join("[REDACTED]").slice(0, 500);
    throw new Error(
      `Jupiter request failed at ${path}: HTTP ${response.status}: ${safeBody}`,
    );
  }
  try {
    return await response.json() as unknown;
  } catch {
    throw new Error(`Jupiter request failed at ${path}: invalid JSON response`);
  }
}
