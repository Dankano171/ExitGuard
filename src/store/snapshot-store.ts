import { appendFile, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import {
  concentrationSnapshotSchema,
  holderSnapshotSchema,
  liquiditySnapshotSchema,
  storedTokenSnapshotSchema,
  type ConcentrationSnapshot,
  type HolderSnapshot,
  type LiquiditySnapshot,
  type StoredTokenSnapshot,
} from "../data/types.js";

const tokenAddressPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function validateSolanaAddress(tokenAddress: string): void {
  if (!tokenAddressPattern.test(tokenAddress)) {
    throw new Error("Token address must be a valid-looking Solana base58 address");
  }
}

export class SnapshotStore {
  constructor(private readonly root = resolve(process.cwd(), ".exitguard", "snapshots")) {}

  async append(tokenAddress: string, snapshot: StoredTokenSnapshot): Promise<void> {
    this.validateAddress(tokenAddress);
    const validated = storedTokenSnapshotSchema.parse(snapshot);
    if (validated.tokenAddress !== tokenAddress) {
      throw new Error("Stored snapshot token address does not match the requested token");
    }

    await mkdir(this.root, { recursive: true });
    await appendFile(this.filePath(tokenAddress), `${JSON.stringify(validated)}\n`, {
      encoding: "utf8",
      flag: "a",
      mode: 0o600,
    });
  }

  async read(tokenAddress: string): Promise<StoredTokenSnapshot[]> {
    this.validateAddress(tokenAddress);
    try {
      const content = await readFile(this.filePath(tokenAddress), "utf8");
      return content.split("\n").filter(Boolean).map((line, index) => {
        let value: unknown;
        try {
          value = JSON.parse(line) as unknown;
        } catch {
          throw new Error(`Snapshot store contains invalid JSON on line ${index + 1}`);
        }
        try {
          return storedTokenSnapshotSchema.parse(value);
        } catch (error) {
          if (error instanceof z.ZodError) {
            throw new Error(`Snapshot store record ${index + 1} has an invalid shape`);
          }
          throw error;
        }
      });
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
  }

  async appendHolderHistory(tokenAddress: string, snapshots: HolderSnapshot[]): Promise<void> {
    this.validateAddress(tokenAddress);
    await this.appendSeries(
      tokenAddress,
      "holders",
      snapshots.map((snapshot) => holderSnapshotSchema.parse(snapshot)),
    );
  }

  async readHolderHistory(tokenAddress: string): Promise<HolderSnapshot[]> {
    this.validateAddress(tokenAddress);
    return this.readSeries(tokenAddress, "holders", holderSnapshotSchema);
  }

  async appendConcentration(tokenAddress: string, snapshot: ConcentrationSnapshot): Promise<void> {
    this.validateAddress(tokenAddress);
    await this.appendSeries(
      tokenAddress,
      "concentration",
      [concentrationSnapshotSchema.parse(snapshot)],
    );
  }

  async readConcentration(tokenAddress: string): Promise<ConcentrationSnapshot[]> {
    this.validateAddress(tokenAddress);
    return this.readSeries(tokenAddress, "concentration", concentrationSnapshotSchema);
  }

  async appendLiquidity(tokenAddress: string, snapshot: LiquiditySnapshot): Promise<void> {
    this.validateAddress(tokenAddress);
    await this.appendSeries(
      tokenAddress,
      "liquidity",
      [liquiditySnapshotSchema.parse(snapshot)],
    );
  }

  async readLiquidity(tokenAddress: string): Promise<LiquiditySnapshot[]> {
    this.validateAddress(tokenAddress);
    return this.readSeries(tokenAddress, "liquidity", liquiditySnapshotSchema);
  }

  private validateAddress(tokenAddress: string): void {
    validateSolanaAddress(tokenAddress);
  }

  private filePath(tokenAddress: string): string {
    const fileName = Buffer.from(tokenAddress, "utf8").toString("base64url");
    return resolve(this.root, `${fileName}.jsonl`);
  }

  private seriesPath(tokenAddress: string, series: string): string {
    const fileName = Buffer.from(tokenAddress, "utf8").toString("base64url");
    return resolve(this.root, `${fileName}.${series}.jsonl`);
  }

  private async appendSeries(tokenAddress: string, series: string, records: unknown[]): Promise<void> {
    if (records.length === 0) return;
    await mkdir(this.root, { recursive: true });
    await appendFile(this.seriesPath(tokenAddress, series), `${records.map((record) => JSON.stringify(record)).join("\n")}\n`, {
      encoding: "utf8",
      flag: "a",
      mode: 0o600,
    });
  }

  private async readSeries<T>(
    tokenAddress: string,
    series: string,
    schema: z.ZodType<T>,
  ): Promise<T[]> {
    try {
      const content = await readFile(this.seriesPath(tokenAddress, series), "utf8");
      return content.split("\n").filter(Boolean).map((line, index) => {
        let value: unknown;
        try {
          value = JSON.parse(line) as unknown;
        } catch {
          throw new Error(`Snapshot store contains invalid ${series} JSON on line ${index + 1}`);
        }
        try {
          return schema.parse(value);
        } catch {
          throw new Error(`Snapshot store ${series} record ${index + 1} has an invalid shape`);
        }
      });
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    error.code === "ENOENT";
}
