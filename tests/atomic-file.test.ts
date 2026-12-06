import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendFileAtomically } from "../src/store/atomic-file.js";

let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

describe("appendFileAtomically", () => {
  it("preserves the previous snapshot file when a simulated crash occurs before rename", async () => {
    directory = await mkdtemp(join(tmpdir(), "exitguard-atomic-"));
    const target = join(directory, "snapshots.jsonl");
    const original = '{"snapshot":1}\n';
    await writeFile(target, original, "utf8");

    await expect(appendFileAtomically(target, '{"snapshot":2}\n', {
      readFile,
      writeFile: async (path, data, options) => {
        await writeFile(path, data, options);
        throw new Error("simulated process crash before atomic rename");
      },
      rename,
    })).rejects.toThrow("simulated process crash");

    expect(await readFile(target, "utf8")).toBe(original);
  });
});
