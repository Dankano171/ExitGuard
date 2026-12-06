import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import type { ExecutionState, RecordedTrade } from "./guards.js";

const stateSchema = z.object({
  trades: z.array(z.object({
    mint: z.string().min(1),
    executedAt: z.string().datetime({ offset: true }),
    signature: z.string().min(1),
  })),
});

export class ExecutionStateStore {
  constructor(private readonly filePath = ".exitguard/executor-state.json") {}

  async read(): Promise<ExecutionState> {
    try {
      const parsed = stateSchema.safeParse(
        JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
      );
      if (!parsed.success) throw new Error("Executor state file has an invalid shape");
      return parsed.data;
    } catch (error) {
      if (isMissingFile(error)) return { trades: [] };
      throw error;
    }
  }

  async append(trade: RecordedTrade): Promise<void> {
    const state = await this.read();
    const next = stateSchema.parse({ trades: [...state.trades, trade] });
    await writeAtomically(this.filePath, `${JSON.stringify(next, null, 2)}\n`);
  }
}

async function writeAtomically(filePath: string, contents: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, contents, { encoding: "utf8", mode: 0o600 });
  await rename(temporaryPath, filePath);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    error.code === "ENOENT";
}
