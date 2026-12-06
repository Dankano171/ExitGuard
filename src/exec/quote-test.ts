import { z } from "zod";

const JUPITER_BASE_URL = "https://api.jup.ag";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const priceEntrySchema = z.object({
  usdPrice: z.number().positive(),
  decimals: z.number().int().min(0).max(30),
}).passthrough();

const quoteSchema = z.object({
  inputMint: z.string(),
  outputMint: z.string(),
  inAmount: z.string(),
  outAmount: z.string(),
  priceImpact: z.number(),
  routePlan: z.array(z.object({
    swapInfo: z.object({ label: z.string().optional() }).passthrough(),
  }).passthrough()),
}).passthrough();

export interface ReadOnlyQuoteResult {
  mint: string;
  requestedUsd: string;
  estimatedInputAmount: string;
  inputAmountRaw: string;
  tokenUsdPrice: number;
  tokenDecimals: number;
  priceFetchedAt: string;
  priceImpact: number;
  quoteFetchedAt: string;
  routeSummary: string[];
  outputAmountRaw: string;
  requestCount: number;
  responseShape: {
    priceFields: string[];
    quoteFields: string[];
    routeStepFields: string[];
    swapInfoFields: string[];
  };
}

export function formatReadOnlyQuoteOutput(result: ReadOnlyQuoteResult): string {
  const key = process.env.JUPITER_API_KEY;
  const output = [
    "READ-ONLY Jupiter quote test (no wallet, build, simulation, signing, or send)",
    `Mint: ${result.mint}`,
    `Requested USD: ${result.requestedUsd} | source=CLI argument <usd> | rawValue=${result.requestedUsd}`,
    `Token price: $${result.tokenUsdPrice} | Jupiter GET /price/v3?ids=${result.mint} ` +
      `@${result.priceFetchedAt} /${result.mint}/usdPrice rawValue=${result.tokenUsdPrice}`,
    `Token decimals: ${result.tokenDecimals} | Jupiter GET /price/v3?ids=${result.mint} ` +
      `@${result.priceFetchedAt} /${result.mint}/decimals rawValue=${result.tokenDecimals}`,
    `Estimated input: ${result.estimatedInputAmount} tokens (${result.inputAmountRaw} raw units) | ` +
      `derived from CLI USD and /price/v3 price+decimals @${result.priceFetchedAt}`,
    `Price impact: ${result.priceImpact}% | Jupiter GET /swap/v2/order ` +
      `@${result.quoteFetchedAt} /priceImpact rawValue=${result.priceImpact}`,
    `Route: ${result.routeSummary.join(" -> ") || "no route steps returned"} | ` +
      `Jupiter GET /swap/v2/order @${result.quoteFetchedAt} /routePlan`,
    `Request count: ${result.requestCount} | internal:quote-test ` +
      `@${result.quoteFetchedAt} /requestCount rawValue=${result.requestCount} ` +
      `(1 Price V3 + 1 Swap V2 order)`,
    `Price response fields: ${result.responseShape.priceFields.join(", ")}`,
    `Order response fields: ${result.responseShape.quoteFields.join(", ")}`,
    `Route step fields: ${result.responseShape.routeStepFields.join(", ")}`,
    `Route swapInfo fields: ${result.responseShape.swapInfoFields.join(", ")}`,
  ].join("\n");
  return key ? output.split(key).join("[REDACTED]") : output;
}

export async function fetchReadOnlyQuote(
  mint: string,
  requestedUsd: string,
  apiKey: string | undefined = process.env.JUPITER_API_KEY,
  fetchImpl: typeof fetch = fetch,
): Promise<ReadOnlyQuoteResult> {
  if (
    !/^\d+(?:\.\d{1,8})?$/.test(requestedUsd) ||
    !Number.isFinite(Number(requestedUsd)) ||
    Number(requestedUsd) <= 0
  ) {
    throw new Error("USD amount must be a positive decimal with at most 8 fractional digits");
  }

  let requestCount = 0;
  const pricePath = "/price/v3";
  const priceResponse = await requestJson(
    pricePath,
    { ids: mint },
    apiKey,
    fetchImpl,
    () => { requestCount += 1; },
  );
  const priceObject = asRecord(priceResponse, "Jupiter Price V3 response");
  const rawPriceEntry = asRecord(priceObject[mint], "Jupiter Price V3 token entry");
  const priceEntry = priceEntrySchema.safeParse(rawPriceEntry);
  if (!priceEntry.success) {
    throw new Error("Jupiter Price V3 did not return valid usdPrice and decimals for this mint");
  }
  const priceFetchedAt = new Date().toISOString();

  const inputAmountRaw = decimalToRawAmount(
    requestedUsd,
    priceEntry.data.usdPrice,
    priceEntry.data.decimals,
  );
  if (inputAmountRaw === "0") {
    throw new Error("Requested USD amount is below one raw token unit at the current price");
  }

  const quotePath = "/swap/v2/order";
  const quoteResponse = await requestJson(
    quotePath,
    {
      inputMint: mint,
      outputMint: USDC_MINT,
      amount: inputAmountRaw,
    },
    apiKey,
    fetchImpl,
    () => { requestCount += 1; },
  );
  const parsedQuote = quoteSchema.safeParse(quoteResponse);
  if (!parsedQuote.success) {
    throw new Error("Jupiter Swap V2 order response did not contain the documented quote fields");
  }
  const quoteObject = asRecord(quoteResponse, "Jupiter Swap V2 order response");
  const quoteFetchedAt = new Date().toISOString();
  const quote = parsedQuote.data;
  if (
    quote.inputMint !== mint ||
    quote.outputMint !== USDC_MINT ||
    quote.inAmount !== inputAmountRaw
  ) {
    throw new Error("Jupiter returned a quote for different swap parameters");
  }

  const steps = Array.isArray(quoteObject.routePlan) ? quoteObject.routePlan : [];
  const firstStep = steps[0];
  const firstSwapInfo = typeof firstStep === "object" && firstStep !== null &&
    "swapInfo" in firstStep && typeof firstStep.swapInfo === "object" &&
    firstStep.swapInfo !== null
    ? firstStep.swapInfo
    : undefined;

  return {
    mint,
    requestedUsd,
    estimatedInputAmount: formatRawAmount(inputAmountRaw, priceEntry.data.decimals),
    inputAmountRaw,
    tokenUsdPrice: priceEntry.data.usdPrice,
    tokenDecimals: priceEntry.data.decimals,
    priceFetchedAt,
    priceImpact: quote.priceImpact,
    quoteFetchedAt,
    routeSummary: quote.routePlan.map((step) => step.swapInfo.label ?? "unlabelled route"),
    outputAmountRaw: quote.outAmount,
    requestCount,
    responseShape: {
      priceFields: Object.keys(rawPriceEntry).sort(),
      quoteFields: Object.keys(quoteObject).sort(),
      routeStepFields: firstStep && typeof firstStep === "object"
        ? Object.keys(firstStep).sort()
        : [],
      swapInfoFields: firstSwapInfo ? Object.keys(firstSwapInfo).sort() : [],
    },
  };
}

async function requestJson(
  path: string,
  params: Record<string, string>,
  apiKey: string | undefined,
  fetchImpl: typeof fetch,
  onRequest: () => void,
): Promise<unknown> {
  const url = new URL(path, JUPITER_BASE_URL);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const headers: Record<string, string> = { accept: "application/json" };
  if (apiKey) headers["x-api-key"] = apiKey;
  onRequest();
  let response: Response;
  try {
    response = await fetchImpl(url, { method: "GET", headers });
  } catch {
    throw new Error(`Jupiter read-only request failed at ${path}: network error`);
  }
  if (!response.ok) {
    throw new Error(`Jupiter read-only request failed at ${path}: HTTP ${response.status}`);
  }
  try {
    return await response.json() as unknown;
  } catch {
    throw new Error(`Jupiter read-only request failed at ${path}: invalid JSON`);
  }
}

function asRecord(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${description} had an unexpected response shape`);
  }
  return value as Record<string, unknown>;
}

function decimalToRawAmount(usd: string, price: number, decimals: number): string {
  const [usdNumerator, usdDenominator] = decimalFraction(usd);
  const [priceNumerator, priceDenominator] = decimalFraction(price.toString());
  const raw = usdNumerator * (10n ** BigInt(decimals)) * priceDenominator /
    (usdDenominator * priceNumerator);
  return raw.toString();
}

function decimalFraction(value: string): [bigint, bigint] {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!match) throw new Error("Price or USD amount is not a valid decimal number");
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? 0);
  const digits = `${match[1]}${fraction}`;
  const scale = fraction.length - exponent;
  if (scale <= 0) return [BigInt(digits) * (10n ** BigInt(-scale)), 1n];
  return [BigInt(digits), 10n ** BigInt(scale)];
}

function formatRawAmount(raw: string, decimals: number): string {
  const amount = BigInt(raw);
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fractional = (amount % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fractional ? `${whole}.${fractional}` : whole.toString();
}
