import { readFile } from "node:fs/promises";
import { parse } from "dotenv";

export async function loadDotEnvVariables(
  allowedNames: readonly string[],
  filePath = ".env",
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const allowed = new Set(allowedNames);
  let contents: string;
  try {
    contents = await readFile(filePath, "utf8");
  } catch (error) {
    if (
      typeof error === "object" && error !== null && "code" in error &&
      error.code === "ENOENT"
    ) {
      return;
    }
    throw error;
  }

  for (const line of contents.split(/\r?\n/)) {
    const name = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
    if (!name || !allowed.has(name) || env[name] !== undefined) continue;
    const value = parse(line)[name];
    if (value !== undefined) env[name] = value;
  }
}
