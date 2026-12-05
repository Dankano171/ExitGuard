import "dotenv/config";

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { CoinGeckoClient, configFromEnv, type CoinGeckoResult } from "../src/coingecko/client.js";

const TOKEN = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump";
const NETWORK = "solana";
const FIXTURES_DIR = fileURLToPath(new URL("../fixtures/", import.meta.url));

interface ProbeRecord {
  endpoint: string;
  status: number | "CONNECTED" | "UNVERIFIED" | "SKIPPED";
  fields: string[];
  headers: Record<string, string>;
  error?: string;
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function getPath(value: unknown, pathParts: string[]): unknown {
  let current: unknown = value;
  for (const part of pathParts) {
    current = object(current)?.[part];
  }
  return current;
}

function collectFieldNames(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) {
    return value.slice(0, 1).flatMap((item) => collectFieldNames(item, prefix));
  }
  const record = object(value);
  if (!record) return [];
  return Object.entries(record).flatMap(([key, child]) => {
    const field = prefix ? `${prefix}.${key}` : key;
    return [field, ...collectFieldNames(child, field)];
  });
}

async function saveJson(name: string, value: unknown): Promise<void> {
  await writeFile(path.join(FIXTURES_DIR, name), `${JSON.stringify(value, null, 2)}\n`);
}

async function request(
  client: CoinGeckoClient,
  endpoint: string,
  fixture: string,
  params?: Record<string, string>,
): Promise<{ result?: CoinGeckoResult; record: ProbeRecord }> {
  try {
    const result = await client.get(endpoint, params);
    await saveJson(fixture, result.body);
    const error = result.ok ? undefined : JSON.stringify(result.body);
    return {
      result,
      record: {
        endpoint,
        status: result.status,
        fields: collectFieldNames(result.body).slice(0, 14),
        headers: result.headers,
        ...(error === undefined ? {} : { error }),
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown request error";
    await saveJson(fixture, { error: message });
    return {
      record: { endpoint, status: "UNVERIFIED", fields: [], headers: {}, error: message },
    };
  }
}

function topPoolAddress(body: unknown): string | undefined {
  const data = getPath(body, ["data"]);
  if (!Array.isArray(data)) return undefined;
  const firstPool = object(data[0]);
  const address = getPath(firstPool, ["attributes", "address"]);
  return typeof address === "string" ? address : undefined;
}

function topHolderAddress(body: unknown): string | undefined {
  const holders = getPath(body, ["data", "attributes", "holders"]);
  if (!Array.isArray(holders)) return undefined;
  const address = getPath(holders[0], ["address"]);
  return typeof address === "string" ? address : undefined;
}

async function probeWebSocket(poolAddress: string | undefined): Promise<ProbeRecord> {
  const endpoint = "wss://stream.coingecko.com/v1 (OnchainOHLCV)";
  const apiKey = process.env.COINGECKO_API_KEY?.trim();
  const header = process.env.COINGECKO_KEY_HEADER?.trim();
  if (!poolAddress || !apiKey || !header) {
    const error = !poolAddress ? "No top pool was discovered" : "Missing WebSocket credentials";
    const result = { status: "SKIPPED", messages: [], error };
    await saveJson("websocket.json", result);
    return { endpoint, status: "SKIPPED", fields: [], headers: {}, error };
  }

  return new Promise((resolve) => {
    const messages: unknown[] = [];
    let subscriptionSent = false;
    let complete = false;
    const socket = new WebSocket("wss://stream.coingecko.com/v1", {
      headers: { [header]: apiKey },
    });
    const finish = async (
      status: number | "CONNECTED" | "UNVERIFIED",
      error?: string,
    ): Promise<void> => {
      if (complete) return;
      complete = true;
      clearTimeout(timeout);
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          command: "unsubscribe",
          identifier: JSON.stringify({ channel: "OnchainOHLCV" }),
        }));
        socket.close();
      } else if (socket.readyState !== WebSocket.CLOSED) {
        socket.terminate();
      }
      const result = { status, messages, ...(error ? { error } : {}) };
      await saveJson("websocket.json", result);
      resolve({
        endpoint,
        status,
        fields: messages.flatMap((message) => collectFieldNames(message)).slice(0, 14),
        headers: {},
        ...(error ? { error } : {}),
      });
    };

    const timeout = setTimeout(() => {
      void finish("UNVERIFIED", `Timed out after receiving ${messages.length} WebSocket messages`);
    }, 60_000);

    socket.on("open", () => {
      socket.send(JSON.stringify({
        command: "subscribe",
        identifier: JSON.stringify({ channel: "OnchainOHLCV" }),
      }));
    });

    socket.on("message", (payload) => {
      const safePayload = payload.toString()
        .split(apiKey).join("[REDACTED]")
        .replace(/https?:\/\/\S+/gi, "[REDACTED_URL]");
      let message: unknown;
      try {
        message = JSON.parse(safePayload) as unknown;
      } catch {
        message = safePayload;
      }
      const record = object(message);
      if (record?.type === "confirm_subscription" && !subscriptionSent) {
        subscriptionSent = true;
        socket.send(JSON.stringify({
          command: "message",
          identifier: JSON.stringify({ channel: "OnchainOHLCV" }),
          data: JSON.stringify({
            "network_id:pool_addresses": [`${NETWORK}:${poolAddress}`],
            interval: "1m",
            token: "base",
            action: "set_pools",
          }),
        }));
        return;
      }

      if (record?.pa === poolAddress) {
        messages.push(message);
        console.log(`WebSocket message ${messages.length}: ${JSON.stringify(message)}`);
        if (messages.length === 3) void finish("CONNECTED");
      } else if (record?.code !== undefined && record.code !== 2000) {
        messages.push(message);
        console.log(`WebSocket response: ${JSON.stringify(message)}`);
        void finish("UNVERIFIED", `WebSocket server returned code ${String(record.code)}`);
      }
    });

    socket.on("error", (error) => {
      const safeMessage = error.message
        .split(apiKey).join("[REDACTED]")
        .replace(/https?:\/\/\S+/gi, "[REDACTED_URL]");
      void finish("UNVERIFIED", safeMessage);
    });
    socket.on("close", (code, reason) => {
      if (!complete) {
        const safeReason = reason.toString()
          .split(apiKey).join("[REDACTED]")
          .replace(/https?:\/\/\S+/gi, "[REDACTED_URL]");
        void finish("UNVERIFIED", `WebSocket closed (${code}): ${safeReason}`);
      }
    });
  });
}

async function main(): Promise<void> {
  await mkdir(FIXTURES_DIR, { recursive: true });
  let client: CoinGeckoClient;
  try {
    client = new CoinGeckoClient(configFromEnv());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid CoinGecko configuration";
    const records: ProbeRecord[] = [
      "top holders",
      "holders chart",
      "top-pool discovery",
      "pool details / liquidity",
      "pool OHLCV (minute)",
      "onchain token price",
      "wallet balances",
      "WebSocket OnchainOHLCV",
    ].map((endpoint) => ({
      endpoint,
      status: "UNVERIFIED",
      fields: [],
      headers: {},
      error: message,
    }));
    const names = [
      "top-holders.json",
      "holders-chart.json",
      "top-pools.json",
      "pool-details.json",
      "pool-ohlcv-minute.json",
      "onchain-token-price.json",
      "wallet-balances.json",
      "websocket.json",
    ];
    for (const name of names) await saveJson(name, { error: message, status: "UNVERIFIED" });
    await saveJson("probe-report.json", { status: "UNVERIFIED", error: message, records });
    console.error(message);
    console.table(records.map(({ endpoint, status, fields }) => ({
      endpoint,
      status,
      fields: fields.join(", "),
    })));
    return;
  }

  const records: ProbeRecord[] = [];
  const holders = await request(
    client,
    `/onchain/networks/${NETWORK}/tokens/${TOKEN}/top_holders`,
    "top-holders.json",
    { holders: "10" },
  );
  records.push(holders.record);

  const chart = await request(
    client,
    `/onchain/networks/${NETWORK}/tokens/${TOKEN}/holders_chart`,
    "holders-chart.json",
    { days: "7" },
  );
  records.push(chart.record);

  const topPools = await request(
    client,
    `/onchain/networks/${NETWORK}/tokens/${TOKEN}/pools`,
    "top-pools.json",
    { page: "1" },
  );
  records.push(topPools.record);
  const poolAddress = topPools.result?.ok ? topPoolAddress(topPools.result.body) : undefined;

  if (poolAddress) {
    const pool = await request(
      client,
      `/onchain/networks/${NETWORK}/pools/${encodeURIComponent(poolAddress)}`,
      "pool-details.json",
      { include_composition: "true" },
    );
    records.push(pool.record);

    const ohlcv = await request(
      client,
      `/onchain/networks/${NETWORK}/pools/${encodeURIComponent(poolAddress)}/ohlcv/minute`,
      "pool-ohlcv-minute.json",
      { aggregate: "1", limit: "100" },
    );
    records.push(ohlcv.record);
  } else {
    const skippedEndpoints: Array<[string, string]> = [
      ["top pool details", "pool-details.json"],
      ["minute pool OHLCV", "pool-ohlcv-minute.json"],
    ];
    for (const [endpoint, fixture] of skippedEndpoints) {
      const error = "Skipped because no top pool address was returned";
      await saveJson(fixture, { error, status: "SKIPPED" });
      records.push({ endpoint, status: "SKIPPED", fields: [], headers: {}, error });
    }
  }

  const price = await request(
    client,
    `/onchain/simple/networks/${NETWORK}/token_price/${TOKEN}`,
    "onchain-token-price.json",
  );
  records.push(price.record);

  const wallet = topHolderAddress(holders.result?.ok ? holders.result.body : undefined);
  if (wallet) {
    const balances = await request(
      client,
      `/onchain/wallets/${encodeURIComponent(wallet)}/balances`,
      "wallet-balances.json",
      { networks: NETWORK },
    );
    records.push(balances.record);
  } else {
    const error = "Skipped because no top holder wallet address was returned";
    await saveJson("wallet-balances.json", { error, status: "SKIPPED" });
    records.push({ endpoint: "wallet balances", status: "SKIPPED", fields: [], headers: {}, error });
  }

  records.push(await probeWebSocket(poolAddress));
  await saveJson("probe-report.json", { generated_at: new Date().toISOString(), records });

  console.table(
    records.map(({ endpoint, status, fields }) => ({
      endpoint,
      status,
      fields: fields.join(", "),
    })),
  );
  console.info("Data provided by CoinGecko / GeckoTerminal.");
  console.info(`CoinGecko HTTP requests made: ${client.requestsMade}`);
}

await main();
