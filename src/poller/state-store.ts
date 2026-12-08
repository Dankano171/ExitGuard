import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const tokenStateSchema = z.object({
  poolAddress: z.string().optional(),
  holderChartAt: z.number().nonnegative().optional(),
  topHoldersAt: z.number().nonnegative().optional(),
  poolDetailsAt: z.number().nonnegative().optional(),
});

const stateSchema = z.object({
  requestsUsed: z.number().int().nonnegative(),
  creditMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  requestsThisMonth: z.number().int().nonnegative().optional(),
  tokens: z.record(z.string(), tokenStateSchema),
});

export type TokenPollState = z.infer<typeof tokenStateSchema>;
export type PollerState = z.infer<typeof stateSchema>;

export class CreditCapReached extends Error {
  constructor(readonly cap: number) {
    super("Configured CoinGecko request cap reached; stopping watch cleanly.");
    this.name = "CreditCapReached";
  }
}

export class PollerStateStore {
  constructor(private readonly filePath = resolve(process.cwd(), ".exitguard", "poller-state.json")) {}

  async read(): Promise<PollerState> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.filePath, "utf8"));
      return stateSchema.parse(parsed);
    } catch (error) {
      if (isMissingFile(error)) return { requestsUsed: 0, tokens: {} };
      if (error instanceof SyntaxError || error instanceof z.ZodError) {
        throw new Error("Persisted poller state is invalid; refusing to reset request count");
      }
      throw error;
    }
  }

  async reserveRequest(cap: number, now = new Date()): Promise<number> {
    const state = await this.read();
    const creditMonth = now.toISOString().slice(0, 7);
    const requestsThisMonth = state.creditMonth === creditMonth
      ? state.requestsThisMonth ?? 0
      : state.creditMonth === undefined
        ? state.requestsThisMonth ?? state.requestsUsed
        : 0;
    if (requestsThisMonth >= cap) throw new CreditCapReached(cap);
    const requestsUsed = state.requestsUsed + 1;
    await this.write({
      ...state,
      requestsUsed,
      creditMonth,
      requestsThisMonth: requestsThisMonth + 1,
    });
    return requestsUsed;
  }

  async updateToken(tokenAddress: string, update: Partial<TokenPollState>): Promise<void> {
    const state = await this.read();
    const current = state.tokens[tokenAddress] ?? {};
    const nextToken: TokenPollState = { ...current, ...update };
    await this.write({
      ...state,
      tokens: { ...state.tokens, [tokenAddress]: nextToken },
    });
  }

  async resetRequestCount(): Promise<void> {
    const state = await this.read();
    await this.write({
      ...state,
      requestsUsed: 0,
      creditMonth: new Date().toISOString().slice(0, 7),
      requestsThisMonth: 0,
    });
  }

  private async write(state: PollerState): Promise<void> {
    const validated = stateSchema.parse(state);
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(validated, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, this.filePath);
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    error.code === "ENOENT";
}
