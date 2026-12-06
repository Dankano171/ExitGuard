import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStateStore } from "../../src/exec/state-store.js";

let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

describe("ExecutionStateStore", () => {
  it("appends confirmed exits and reads them back", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-exec-state-"));
    const store = new ExecutionStateStore(join(directory, "state.json"));
    expect(await store.read()).toEqual({ trades: [] });
    await store.append({
      mint: "token-mint",
      executedAt: "2026-12-06T12:00:00.000Z",
      signature: "confirmed-signature",
    });
    expect((await store.read()).trades).toHaveLength(1);
  });

  it("rejects malformed state instead of treating it as empty", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-exec-state-invalid-"));
    const file = join(directory, "state.json");
    await writeFile(file, '{"trades":"not-an-array"}');
    await expect(new ExecutionStateStore(file).read()).rejects.toThrow(
      "Executor state file has an invalid shape",
    );
  });
});
