export interface CoinGeckoConfig {
  baseUrl: string;
  apiKey: string;
  keyHeader: string;
  maxRequests: number;
  cacheTtlMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, "info" | "warn" | "error">;
  onRequest?: () => void | Promise<void>;
  onResponse?: (response: {
    path: string;
    status: number;
    contentType: string | null;
    bodyPreview: string;
    rawBody: string;
  }) => void | Promise<void>;
}

export interface CoinGeckoResult {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: unknown;
  rawBody: string;
}

interface CacheEntry {
  expiresAt: number;
  result: CoinGeckoResult;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): CoinGeckoConfig {
  const baseUrl = env.COINGECKO_BASE_URL?.trim();
  const apiKey = env.COINGECKO_API_KEY?.trim();
  const keyHeader = env.COINGECKO_KEY_HEADER?.trim();

  if (!baseUrl || !apiKey || !keyHeader) {
    throw new Error(
      "Missing CoinGecko configuration: COINGECKO_BASE_URL, COINGECKO_API_KEY, and COINGECKO_KEY_HEADER are required",
    );
  }

  const maxRequests = Number(env.COINGECKO_MAX_REQUESTS ?? "100");
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1) {
    throw new Error("COINGECKO_MAX_REQUESTS must be a positive integer");
  }

  return { baseUrl, apiKey, keyHeader, maxRequests };
}

export class CoinGeckoClient {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly fetchImpl: typeof fetch;
  private readonly logger: Pick<Console, "info" | "warn" | "error">;
  private readonly cacheTtlMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly baseUrl: string;
  private requestCount = 0;

  constructor(private readonly config: CoinGeckoConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.logger = config.logger ?? console;
    this.cacheTtlMs = config.cacheTtlMs ?? 30_000;
    this.maxRetries = config.maxRetries ?? 2;
    this.retryBaseMs = config.retryBaseMs ?? 250;
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
  }

  get requestsMade(): number {
    return this.requestCount;
  }

  async get(path: string, params: Record<string, string> = {}): Promise<CoinGeckoResult> {
    const url = new URL(`${this.baseUrl}/${path.replace(/^\/+/, "")}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }

    const cacheKey = url.toString();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }

    for (let attempt = 0; ; attempt += 1) {
      if (this.requestCount >= this.config.maxRequests) {
        throw new Error("CoinGecko request limit reached");
      }

      await this.config.onRequest?.();
      this.requestCount += 1;
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: "GET",
          headers: {
            accept: "application/json",
            [this.config.keyHeader]: this.config.apiKey,
          },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown network error";
        const safeReason = this.sanitize(reason);
        this.safeLog("error", `CoinGecko network request failed: ${safeReason}`);
        throw new Error(`CoinGecko network request failed: ${safeReason}`);
      }

      const bodyText = this.sanitizeBody(await response.text());
      const result: CoinGeckoResult = {
        status: response.status,
        ok: response.ok,
        headers: this.responseHeaders(response.headers),
        body: this.parseBody(bodyText),
        rawBody: bodyText,
      };
      const basePath = new URL(this.baseUrl).pathname.replace(/\/+$/, "");
      const endpointPath = basePath && url.pathname.startsWith(`${basePath}/`)
        ? url.pathname.slice(basePath.length)
        : url.pathname;
      await this.config.onResponse?.({
        path: endpointPath,
        status: response.status,
        contentType: response.headers.get("content-type"),
        bodyPreview: bodyText.slice(0, 300),
        rawBody: bodyText,
      });

      if (
        (response.status === 429 || response.status >= 500) &&
        attempt < this.maxRetries
      ) {
        this.safeLog(
          "warn",
          `CoinGecko returned HTTP ${response.status}; retry ${attempt + 1} of ${this.maxRetries}`,
        );
        await this.sleep(this.retryDelay(response.headers.get("retry-after"), attempt));
        continue;
      }

      this.safeLog("info", `CoinGecko response HTTP ${response.status}`);
      this.cache.set(cacheKey, { expiresAt: Date.now() + this.cacheTtlMs, result });
      return result;
    }
  }

  private parseBody(text: string): unknown {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }

  private responseHeaders(headers: Headers): Record<string, string> {
    return Object.fromEntries(
      [...headers.entries()]
        .filter(([name]) => !/authorization|api.?key|set-cookie/i.test(name))
        .map(([name, value]) => [name, this.sanitize(value)]),
    );
  }

  private retryDelay(retryAfter: string | null, attempt: number): number {
    if (retryAfter) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds)) {
        return Math.max(0, seconds * 1000);
      }

      const dateMs = Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(dateMs) && dateMs > 0) {
        return dateMs;
      }
    }
    return this.retryBaseMs * 2 ** attempt;
  }

  private sanitize(value: string): string {
    return value
      .split(this.config.apiKey).join("[REDACTED]")
      .split(this.baseUrl).join("[REDACTED_URL]")
      .replace(/https?:\/\/\S+/gi, "[REDACTED_URL]");
  }

  private sanitizeBody(value: string): string {
    return value
      .split(this.config.apiKey).join("[REDACTED]")
      .split(this.baseUrl).join("[REDACTED_URL]")
      .replace(
        /([?&](?:x_cg_pro_api_key|x_cg_demo_api_key|api_key|apikey|key|token)=)[^&#"\\\s]*/gi,
        "$1[REDACTED]",
      );
  }

  private safeLog(level: "info" | "warn" | "error", message: string): void {
    this.logger[level](this.sanitize(message));
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
