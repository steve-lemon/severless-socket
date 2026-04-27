import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import { spawn } from "node:child_process";
import test from "node:test";
import type { Readable } from "node:stream";
import WebSocket from "ws";

interface Envelope {
  type: string;
  sessionId?: string;
  requestId?: string;
  messageId?: string;
  payload: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

const HOST = "127.0.0.1";
const PORT = 8791;
const URL = `ws://${HOST}:${PORT}/ws`;

test("mock server creates a session and responds to ping", async () => {
  const server = await startMockServer();

  try {
    const events = await withSocket(async (ws, received) => {
      await waitForOpen(ws);
      ws.send(
        JSON.stringify({
          type: "session.init",
          messageId: "spec-session-init",
          timestamp: Date.now(),
          payload: {
            client: "node",
            authToken: "valid-test-token",
            subscriptions: ["chat:lobby"]
          }
        })
      );

      const created = await waitForMessage(received, "session.created");
      assert.equal(typeof created.sessionId, "string");
      assert.equal(created.payload.resumed, false);

      ws.send(
        JSON.stringify({
          type: "ping",
          sessionId: created.sessionId,
          messageId: "spec-ping",
          timestamp: Date.now(),
          payload: {}
        })
      );

      const pong = await waitForMessage(received, "pong");
      assert.equal(pong.requestId, "spec-ping");
      assert.equal(typeof pong.payload.serverTime, "number");

      return received;
    });

    assert.ok(events.some((event) => event.type === "server.ready"));
    assert.ok(events.some((event) => event.type === "session.created"));
    assert.ok(events.some((event) => event.type === "pong"));
  } finally {
    stopProcess(server);
  }
});

test("mock server auto-chunks oversized text responses using the configured packet limit", async () => {
  const server = await startMockServer({
    MOCK_MAX_PACKET_BYTES: "4096",
    MOCK_CHUNK_PAYLOAD_BYTES: "1024"
  });

  try {
    await withSocket(async (ws, received) => {
      await waitForOpen(ws);
      ws.send(
        JSON.stringify({
          type: "session.init",
          messageId: "spec-session-init-2",
          timestamp: Date.now(),
          payload: {
            client: "node",
            authToken: "valid-test-token"
          }
        })
      );

      const created = await waitForMessage(received, "session.created");

      const largeText = "가".repeat(2500);
      ws.send(
        JSON.stringify({
          type: "request",
          sessionId: created.sessionId,
          messageId: "spec-large-request",
          timestamp: Date.now(),
          payload: {
            action: "echo-large-text",
            mode: "request-response",
            char: "가",
            repeat: 2500
          }
        })
      );

      const chunks = await waitForMessages(received, "response.chunk", 2);
      const complete = await waitForMessage(received, "response.complete");

      assert.ok(chunks.length > 1);
      assert.equal(complete.meta?.fieldPath, "echoed");
      assert.equal(complete.meta?.totalSize, Buffer.byteLength(largeText, "utf8"));
      assert.equal(complete.payload.checksum, sha256(largeText));

      const reconstructed = chunks
        .sort((left, right) => Number(left.payload.chunkIndex) - Number(right.payload.chunkIndex))
        .map((event) => String(event.payload.chunkData ?? event.payload.data ?? ""))
        .join("");

      assert.equal(reconstructed, largeText);

      for (const chunk of chunks) {
        const serialized = JSON.stringify(chunk);
        assert.ok(Buffer.byteLength(serialized, "utf8") <= 4096);
      }
    });
  } finally {
    stopProcess(server);
  }
});

test("mock server rejects incoming packets that exceed the configured max size", async () => {
  const server = await startMockServer({
    MOCK_MAX_PACKET_BYTES: "4096"
  });

  try {
    await withSocket(async (ws, received) => {
      await waitForOpen(ws);

      const oversizedText = "x".repeat(6_000);
      ws.send(
        JSON.stringify({
          type: "session.init",
          messageId: "oversized-init",
          timestamp: Date.now(),
          payload: {
            client: "node",
            text: oversizedText
          }
        })
      );

      const error = await waitForMessage(received, "error");
      assert.equal(error.payload.code, "413");
      assert.equal(error.payload.name, "PACKET_TOO_LARGE");
      assert.match(String(error.payload.message), /^413 PACKET_TOO_LARGE - .* @handleIncoming\(\)$/);
    });
  } finally {
    stopProcess(server);
  }
});

async function startMockServer(
  env: Record<string, string> = {}
): Promise<ChildProcessByStdio<null, Readable, Readable>> {
  const child = spawn("node", ["dist/mock-server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      MOCK_SERVER_HOST: HOST,
      MOCK_SERVER_PORT: String(PORT),
      ...env
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let started = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");

  child.stdout.on("data", (chunk: string) => {
    if (chunk.includes("mock-server.started")) {
      started = true;
    }
  });

  const [code] = (await Promise.race([
    once(child, "spawn").then(() => waitUntil(() => started, 5_000).then(() => [null])),
    once(child, "exit")
  ])) as [number | null];

  if (code !== null && code !== undefined) {
    throw new Error(`Mock server exited before startup with code ${code}.`);
  }

  return child;
}

async function withSocket<T>(run: (ws: WebSocket, received: Envelope[]) => Promise<T>): Promise<T> {
  const received: Envelope[] = [];
  const ws = new WebSocket(URL);
  ws.on("message", (raw) => {
    received.push(JSON.parse(String(raw)) as Envelope);
  });

  try {
    return await run(ws, received);
  } finally {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }
}

async function waitForOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) {
    return;
  }
  await once(ws, "open");
}

async function waitForMessage(received: Envelope[], type: string, timeoutMs = 5_000): Promise<Envelope> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const found = received.find((event) => event.type === type);
    if (found) {
      return found;
    }
    await delay(25);
  }
  throw new Error(`Timed out waiting for message type "${type}".`);
}

async function waitForMessages(
  received: Envelope[],
  type: string,
  minimumCount: number,
  timeoutMs = 5_000
): Promise<Envelope[]> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const matches = received.filter((event) => event.type === type);
    if (matches.length >= minimumCount) {
      return matches;
    }
    await delay(25);
  }
  throw new Error(`Timed out waiting for at least ${minimumCount} "${type}" messages.`);
}

function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
        return;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        clearInterval(timer);
        reject(new Error("Timed out waiting for condition."));
      }
    }, 25);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stopProcess(child: ChildProcessByStdio<null, Readable, Readable>): void {
  if (!child.killed) {
    child.kill("SIGTERM");
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
