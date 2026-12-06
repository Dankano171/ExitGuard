import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface AtomicFileOperations {
  readFile: typeof readFile;
  writeFile: typeof writeFile;
  rename: typeof rename;
}

const fileOperations: AtomicFileOperations = { readFile, writeFile, rename };

export async function appendFileAtomically(
  filePath: string,
  contents: string,
  operations: AtomicFileOperations = fileOperations,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });

  let existing = "";
  try {
    existing = await operations.readFile(filePath, "utf8");
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }

  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  await operations.writeFile(temporaryPath, `${existing}${contents}`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await operations.rename(temporaryPath, filePath);
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    error.code === "ENOENT";
}
