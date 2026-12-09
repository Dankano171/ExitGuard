export function sanitizeDebugStack(
  error: unknown,
  secrets: readonly string[] = [
    process.env.JUPITER_API_KEY ?? "",
    process.env.COINGECKO_API_KEY ?? "",
  ],
): string {
  let stack = error instanceof Error
    ? error.stack ?? error.message
    : String(error);

  for (const secret of secrets) {
    if (secret) stack = stack.split(secret).join("[REDACTED]");
  }

  return stack
    .replace(/\b(?:x-api-key|api-key|authorization)\s*[:=]\s*[^\r\n]*/gi, "[REDACTED HEADER]")
    .replace(/https?:\/\/[^\s"'<>)}\]]+/gi, "[REDACTED URL]");
}
