import "dotenv/config";

import { appendFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { z } from "zod";
import { configFromEnv } from "../src/coingecko/client.js";
import { evidenced, renderEvidenceTrace } from "../src/evidence/evidence.js";

const POOLS_FIXTURE = fileURLToPath(new URL("../fixtures/top-pools.json", import.meta.url));
const ENDPOINTS_DOC = fileURLToPath(new URL("../docs/ENDPOINTS.md", import.meta.url));
const CHANNEL = "OnchainOHLCV";
const ALLOWED_INTERVALS = ["1s", "1m", "5m", "15m", "1h", "2h", "4h", "8h", "12h", "1d"] as const;
const intervalSchema = z.enum(ALLOWED_INTERVALS);
const FIELD_MEANINGS: Record<string, string> = {
  ch: "channel type",
  n: "network identifier",
  pa: "pool address",
  to: "base or quote token side",
  i: "candle interval",
  o: "open price in USD",
  h: "high price in USD",
  l: "low price in USD",
  c: "close price in USD",
  v: "volume in USD",
  t: "candle open timestamp in Unix seconds",
};

function firstPoolAddress(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("data" in value) ||
    !Array.isArray(value.data)) return undefined;
  const first = value.data[0];
  if (typeof first !== "object" || first === null || !("attributes" in first) ||
    typeof first.attributes !== "object" || first.attributes === null ||
    !("address" in first.attributes) || typeof first.attributes.address !== "string") {
    return undefined;
  }
  return first.attributes.address;
}

function redact(message: string, key: string): string {
  return message.split(key).join("[REDACTED]").replace(/https?:\/\/\S+/gi, "[REDACTED_URL]");
}

async function appendObservedFields(
  messages: Record<string, unknown>[],
  verified: boolean,
): Promise<void> {
  const observed = [...new Set(messages.flatMap((message) => Object.keys(message)))].sort();
  const fetchedAt = new Date().toISOString();
  const lines = [
    "",
    `### ${verified ? "VERIFIED" : "PARTIAL / UNVERIFIED"} WebSocket update fields (${fetchedAt})`,
    "",
    verified
      ? "Verified after receiving three live `OnchainOHLCV` updates for one Solana pool:"
      : `Observed in ${messages.length} live update(s); the required three-update verification was not completed:`,
    "",
    ...observed.map((key) =>
      `- \`${key}\`: ${FIELD_MEANINGS[key] ?? "Observed field; meaning UNVERIFIED in the API reference."}`,
    ),
    "",
  ];
  await appendFile(ENDPOINTS_DOC, `${lines.join("\n")}\n`, "utf8");
}

async function main(): Promise<void> {
  const config = configFromEnv();
  const fixture = JSON.parse(await readFile(POOLS_FIXTURE, "utf8")) as unknown;
  const poolAddress = process.argv[2] ?? firstPoolAddress(fixture);
  const interval = intervalSchema.parse(process.argv[3] ?? "1s");
  if (!poolAddress) {
    throw new Error("Usage: npm run ws-check -- [poolAddress] [interval]");
  }

  await new Promise<void>((resolve, reject) => {
    const messages: Record<string, unknown>[] = [];
    let handshakeComplete = false;
    let channelConfirmed = false;
    let finished = false;
    const socket = new WebSocket("wss://stream.coingecko.com/v1", {
      headers: { [config.keyHeader]: config.apiKey },
    });
    const timeout = setTimeout(() => {
      void finish(new Error("Timed out before receiving three live OHLCV updates"));
    }, 90_000);

    const finish = async (error?: Error): Promise<void> => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          command: "unsubscribe",
          identifier: JSON.stringify({ channel: CHANNEL }),
        }));
        socket.close();
      } else if (socket.readyState !== WebSocket.CLOSED) {
        socket.terminate();
      }

      if (!error && messages.length === 3) {
        try {
          await appendObservedFields(messages, true);
        } catch (writeError) {
          reject(writeError);
          return;
        }
        console.info("Received three live updates; WebSocket fields appended as VERIFIED.");
        const creditEstimate = evidenced(
          0.3,
          {
            endpoint: "https://docs.coingecko.com/websocket.md",
            paramsWithoutKey: { responses: "3" },
            fetchedAt: new Date().toISOString(),
          },
          { creditsPerResponse: 0.1, responses: 3 },
          "#credit-charge",
        );
        console.info(JSON.stringify({ documentedCreditEstimate: creditEstimate }));
        resolve();
      } else {
        if (messages.length > 0) {
          try {
            await appendObservedFields(messages, false);
          } catch (writeError) {
            reject(writeError);
            return;
          }
        }
        reject(error ?? new Error("WebSocket ended before three live updates arrived"));
      }
    };

    socket.on("message", (payload) => {
      const safePayload = redact(payload.toString(), config.apiKey);
      let decoded: unknown;
      try {
        decoded = JSON.parse(safePayload) as unknown;
      } catch {
        return;
      }
      if (typeof decoded !== "object" || decoded === null) return;
      const message = decoded as Record<string, unknown>;

      if (!handshakeComplete && (message.code === 3000 || message.type === "welcome")) {
        handshakeComplete = true;
        socket.send(JSON.stringify({
          command: "subscribe",
          identifier: JSON.stringify({ channel: CHANNEL }),
        }));
        return;
      }
      if (!channelConfirmed && message.type === "confirm_subscription") {
        channelConfirmed = true;
        socket.send(JSON.stringify({
          command: "message",
          identifier: JSON.stringify({ channel: CHANNEL }),
          data: JSON.stringify({
            "network_id:pool_addresses": [`solana:${poolAddress}`],
            interval,
            token: "base",
            action: "set_pools",
          }),
        }));
        return;
      }
      if (message.code !== undefined && message.code !== 2000 && message.code !== 3000) {
        void finish(new Error("CoinGecko WebSocket returned an unsuccessful response"));
        return;
      }
      if (message.ch !== "G3" || message.pa !== poolAddress) return;

      messages.push(message);
      const evidence = evidenced(
        message,
        {
          endpoint: "wss://stream.coingecko.com/v1 (OnchainOHLCV)",
          paramsWithoutKey: {
            network: "solana",
            pool_address: poolAddress,
            interval,
            token: "base",
          },
          fetchedAt: new Date().toISOString(),
        },
        message,
        "",
      );
      const countEvidence = evidenced(
        messages.length,
        {
          endpoint: "internal:OnchainOHLCV",
          paramsWithoutKey: { pool_address: poolAddress },
          fetchedAt: new Date().toISOString(),
        },
        messages.length,
        "/messagesReceived",
      );
      console.log(JSON.stringify({
        update: countEvidence,
        data: evidence.value,
        evidence: evidence.evidence,
      }));
      console.log(renderEvidenceTrace([...evidence.evidence, ...countEvidence.evidence]));
      if (messages.length === 3) void finish();
    });

    socket.on("error", (error) => {
      void finish(new Error(redact(error.message, config.apiKey)));
    });
    socket.on("close", () => {
      if (!finished) void finish(new Error("CoinGecko WebSocket closed before three live updates"));
    });
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "CoinGecko WebSocket check failed";
  console.error(message);
  process.exitCode = 1;
});
