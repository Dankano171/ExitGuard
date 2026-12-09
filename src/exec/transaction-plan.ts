import type { ExecutionConfig } from "./guards.js";
import {
  appendMemoInstruction,
  buildExitTx,
  quoteExit,
  TransactionSizeError,
  type BuiltExitTransaction,
  type ExitQuote,
} from "./jupiter.js";

const RETRY_MAX_ACCOUNTS = 32;

export interface ExitTransactionPlan {
  quote: ExitQuote;
  built: BuiltExitTransaction;
  memoIncluded: boolean;
  memoSeparate: boolean;
  retryUsed: boolean;
}

export interface TransactionPlanDependencies {
  quote: typeof quoteExit;
  build: typeof buildExitTx;
}

export async function prepareExitTransaction(options: {
  mint: string;
  amountRaw: string;
  slippageBps: number;
  userPubkey: string;
  config: ExecutionConfig;
  memo?: string;
  fetchImpl?: typeof fetch;
  dependencies?: Partial<TransactionPlanDependencies>;
}): Promise<ExitTransactionPlan> {
  const dependencies = {
    quote: quoteExit,
    build: buildExitTx,
    ...options.dependencies,
  };
  const fetchImpl = options.fetchImpl ?? fetch;
  const quotes: ExitQuote[] = [];
  const firstQuote = await requestQuote(dependencies.quote, options, fetchImpl);
  quotes.push(firstQuote);

  let builtWithoutMemo: BuiltExitTransaction;
  let retryUsed = false;
  try {
    builtWithoutMemo = await dependencies.build(
      firstQuote,
      options.userPubkey,
      options.config,
      fetchImpl,
    );
  } catch (error) {
    if (!(error instanceof TransactionSizeError)) throw error;
    retryUsed = true;
    const retry = await retryWithFewerAccounts(
      dependencies,
      options,
      fetchImpl,
      quotes,
    );
    builtWithoutMemo = retry.built;
  }

  if (options.memo === undefined) {
    return {
      quote: mergeQuotes(quotes),
      built: builtWithoutMemo,
      memoIncluded: false,
      memoSeparate: false,
      retryUsed,
    };
  }

  try {
    return {
      quote: mergeQuotes(quotes),
      built: appendMemoInstruction(builtWithoutMemo, options.memo),
      memoIncluded: true,
      memoSeparate: false,
      retryUsed,
    };
  } catch (error) {
    if (!(error instanceof TransactionSizeError)) throw error;
    if (retryUsed) {
      return {
        quote: mergeQuotes(quotes),
        built: builtWithoutMemo,
        memoIncluded: false,
        memoSeparate: true,
        retryUsed: true,
      };
    }

    retryUsed = true;
    const retry = await retryWithFewerAccounts(
      dependencies,
      options,
      fetchImpl,
      quotes,
    );
    try {
      return {
        quote: mergeQuotes(quotes),
        built: appendMemoInstruction(retry.built, options.memo),
        memoIncluded: true,
        memoSeparate: false,
        retryUsed,
      };
    } catch (retryError) {
      if (!(retryError instanceof TransactionSizeError)) throw retryError;
      return {
        quote: mergeQuotes(quotes),
        built: retry.built,
        memoIncluded: false,
        memoSeparate: true,
        retryUsed,
      };
    }
  }
}

async function retryWithFewerAccounts(
  dependencies: TransactionPlanDependencies,
  options: {
    mint: string;
    amountRaw: string;
    slippageBps: number;
    userPubkey: string;
    config: ExecutionConfig;
  },
  fetchImpl: typeof fetch,
  quotes: ExitQuote[],
): Promise<{ built: BuiltExitTransaction }> {
  const retryQuote = await requestQuote(dependencies.quote, options, fetchImpl);
  quotes.push(retryQuote);
  const built = await dependencies.build(
    retryQuote,
    options.userPubkey,
    options.config,
    fetchImpl,
    { maxAccounts: RETRY_MAX_ACCOUNTS },
  );
  return { built };
}

async function requestQuote(
  quote: typeof quoteExit,
  options: {
    mint: string;
    amountRaw: string;
    slippageBps: number;
    config: ExecutionConfig;
  },
  fetchImpl: typeof fetch,
): Promise<ExitQuote> {
  return quote(
    options.mint,
    options.amountRaw,
    options.slippageBps,
    options.config,
    fetchImpl,
  );
}

function mergeQuotes(quotes: ExitQuote[]): ExitQuote {
  const latest = quotes.at(-1);
  if (!latest) throw new Error("No Jupiter quote was produced");
  return {
    ...latest,
    tradeSizeUsd: Math.max(...quotes.map((quote) => quote.tradeSizeUsd)),
    impactPct: Math.max(...quotes.map((quote) => quote.impactPct)),
    slippageBps: Math.max(...quotes.map((quote) => quote.slippageBps)),
    evidence: quotes.flatMap((quote) => quote.evidence),
  };
}
