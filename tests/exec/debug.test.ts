import { describe, expect, it } from "vitest";
import { sanitizeDebugStack } from "../../src/exec/debug.js";

describe("sanitizeDebugStack", () => {
  it("redacts secrets, request headers, and URLs", () => {
    const secret = "fixture-secret-value";
    const error = new Error(
      `request failed with ${secret}; see https://rpc.example.test/?token=${secret}\nx-api-key: ${secret}`,
    );

    const stack = sanitizeDebugStack(error, [secret]);

    expect(stack).not.toContain(secret);
    expect(stack).not.toContain("x-api-key");
    expect(stack).not.toContain("rpc.example.test");
    expect(stack).toContain("[REDACTED HEADER]");
    expect(stack).toContain("[REDACTED URL]");
  });
});
