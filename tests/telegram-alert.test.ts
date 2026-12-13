import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const mint = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const scriptPath = join(process.cwd(), "scripts", "telegram-alert.sh");
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })
  ));
});

async function setupAlertFiles(narratives?: unknown): Promise<{
  directory: string;
  capturePath: string;
  narrativesPath: string;
}> {
  const directory = await mkdtemp(join(tmpdir(), "exitguard-telegram-alert-"));
  directories.push(directory);
  const bin = join(directory, "bin");
  await mkdir(bin);

  const capturePath = join(directory, "telegram-text.txt");
  const curlPath = join(bin, "curl");
  await writeFile(curlPath, `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--data-urlencode" ]; then
    shift
    case "$1" in
      text=*) printf '%s' "\${1#text=}" > "$CURL_TEXT_CAPTURE" ;;
    esac
  fi
  shift
done
exit 0
`, "utf8");
  await chmod(curlPath, 0o755);

  const currentPath = join(directory, "live-summary.json");
  const previousPath = join(directory, "previous-summary.json");
  const narrativesPath = join(directory, "narratives.json");
  await writeFile(currentPath, JSON.stringify({
    executorPreviews: [{
      tokenAddress: mint,
      snapshotEvaluation: { verdict: "EXIT" },
    }],
  }), "utf8");
  await writeFile(previousPath, JSON.stringify({ executorPreviews: [] }), "utf8");
  if (narratives !== undefined) {
    await writeFile(narrativesPath, typeof narratives === "string"
      ? narratives
      : JSON.stringify(narratives), "utf8");
  }
  return { directory, capturePath, narrativesPath };
}

async function sendAlert(
  directory: string,
  capturePath: string,
  narrativesPath: string,
): Promise<{ stdout: string; stderr: string; status: number | null; text: string }> {
  const result = spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`,
      NEW_FILE: join(directory, "live-summary.json"),
      PREV_FILE: join(directory, "previous-summary.json"),
      NARRATIVES_FILE: narrativesPath,
      CURL_TEXT_CAPTURE: capturePath,
      TELEGRAM_BOT_TOKEN: "test-secret-token",
      TELEGRAM_CHAT_ID: "test-chat",
    },
  });
  let text = "";
  try {
    text = await readFile(capturePath, "utf8");
  } catch {
    // Missing capture means the script did not invoke Telegram.
  }
  return {
    stdout: result.stdout,
    stderr: result.stderr,
    status: result.status,
    text,
  };
}

function narrativeEntry(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: "2026-12-13T21:00:00.000Z",
    provider: "gemini",
    model: "configured-flash-model",
    entries: [{
      mint,
      text: { summary: "The recorded holder trend is near its configured boundary." },
      validation: { passed: true, checks: ["all-checks"] },
    }],
    fallbacks: [],
    ...overrides,
  };
}

const deterministicAlert = `ExitGuard alert: ${mint.slice(0, 6)}...${mint.slice(-4)} is now EXIT.
Full mint: ${mint}
The deterministic engine found 2 or more structural factors past threshold. Data trail: https://dankano171.github.io/ExitGuard/
Dry-run monitor only. Not financial advice.`;

describe("Telegram EXIT alert optional evidence note", () => {
  it("appends a matching validated summary and model without changing EXIT triggering", async () => {
    const setup = await setupAlertFiles(narrativeEntry());
    const result = await sendAlert(
      setup.directory,
      setup.capturePath,
      setup.narrativesPath,
    );

    expect(result.status).toBe(0);
    expect(result.text).toBe(
      `${deterministicAlert}\n\nOptional Evidence Note (Non-Decision):\n` +
        "The recorded holder trend is near its configured boundary.\n" +
        "Model: configured-flash-model",
    );
    expect(result.stdout).toContain(`alert sent for ${mint.slice(0, 6)}`);
    expect(result.stderr).toBe("");
    expect(result.text.length).toBeLessThan(4096);
  });

  it.each([
    ["missing narratives file", undefined],
    ["malformed narratives JSON", "{not-json"],
    ["mint listed as fallback", narrativeEntry({
      fallbacks: [{ mint, status: "fallback", reason: "unavailable" }],
    })],
    ["entry failed validation", narrativeEntry({
      entries: [{
        mint,
        text: { summary: "Unvalidated text." },
        validation: { passed: false, checks: [] },
      }],
    })],
    ["entry has no summary", narrativeEntry({
      entries: [{ mint, text: { summary: "  " }, validation: { passed: true } }],
    })],
    ["summary contains the Telegram bot token", narrativeEntry({
      entries: [{
        mint,
        text: { summary: "Sensitive test-secret-token" },
        validation: { passed: true },
      }],
    })],
  ])("sends the exact deterministic message for %s", async (_label, narratives) => {
    const setup = await setupAlertFiles(narratives);
    const result = await sendAlert(
      setup.directory,
      setup.capturePath,
      setup.narrativesPath,
    );

    expect(result.status).toBe(0);
    expect(result.text).toBe(deterministicAlert);
    expect(result.stdout).toContain(`alert sent for ${mint.slice(0, 6)}`);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("test-secret-token");
    expect(result.text).not.toContain("test-secret-token");
  });

});
