import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

import WebSocket from "ws";

import { compareComparableLogStreams, type NormalizedComparableLogEvent } from "./logger.js";
import { nowMs } from "./time.js";
import type { ComparableLogEvent, Envelope } from "./types.js";

export interface TargetRuntime {
  name: "mock" | "real";
  url: string;
  start?: (logs: ComparableLogEvent[]) => Promise<ChildProcessByStdio<null, Readable, Readable>>;
}

export interface TraceResult {
  events: Envelope[];
  logs: ComparableLogEvent[];
}

export async function runBasicHandshakeTrace(target: TargetRuntime): Promise<TraceResult> {
  const logs: ComparableLogEvent[] = [];
  const processHandle = target.start ? await target.start(logs) : undefined;
  try {
    const events: Envelope[] = [];
    const ws = new WebSocket(target.url);
    ws.on("message", (raw) => {
      events.push(JSON.parse(String(raw)) as Envelope);
    });
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        type: "session.init",
        messageId: `conformance-${target.name}`,
        timestamp: nowMs(),
        payload: {
          client: "node",
          authToken: "valid-test-token"
        }
      })
    );
    await waitForMessage(events, "session.created");
    ws.close();

    return { events, logs };
  } finally {
    processHandle?.kill("SIGTERM");
  }
}

export function compareTraces(left: TraceResult, right: TraceResult): {
  matches: boolean;
  logMatches: boolean;
  leftLogs: NormalizedComparableLogEvent[];
  rightLogs: NormalizedComparableLogEvent[];
} {
  const logComparison = compareComparableLogStreams(left.logs, right.logs);
  return {
    matches: normalizeEvents(left.events) === normalizeEvents(right.events),
    logMatches: logComparison.matches,
    leftLogs: logComparison.leftNormalized,
    rightLogs: logComparison.rightNormalized
  };
}

export async function startLocalMock(
  url: string,
  port: number,
  logs: ComparableLogEvent[] = []
): Promise<ChildProcessByStdio<null, Readable, Readable>> {
  const child = spawn("node", ["dist/mock-server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      MOCK_SERVER_HOST: "127.0.0.1",
      MOCK_SERVER_PORT: String(port)
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    for (const line of chunk.split("\n")) {
      if (!line.includes("serverless-socket-log/v1")) {
        continue;
      }
      logs.push(JSON.parse(line) as ComparableLogEvent);
    }
  });
  await waitUntilStarted(child);
  assert.ok(url.includes(String(port)));
  return child;
}

async function waitForMessage(received: Envelope[], type: string, timeoutMs = 5_000): Promise<Envelope> {
  const startedAt = nowMs();
  while (nowMs() - startedAt < timeoutMs) {
    const found = received.find((event) => event.type === type);
    if (found) {
      return found;
    }
    await delay(25);
  }
  throw new Error(`Timed out waiting for message type "${type}".`);
}

async function waitUntilStarted(child: ChildProcessByStdio<null, Readable, Readable>): Promise<void> {
  let started = false;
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
    throw new Error(`Target exited before startup with code ${code}.`);
  }
}

function normalizeEvents(events: Envelope[]): string {
  return JSON.stringify(
    events.map((event) => ({
      type: event.type,
      hasSessionId: Boolean(event.sessionId),
      requestId: event.requestId,
      payloadKeys: Object.keys((event.payload ?? {}) as Record<string, unknown>).sort()
    }))
  );
}

function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = nowMs();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (nowMs() - startedAt >= timeoutMs) {
        clearInterval(timer);
        reject(new Error("Timed out waiting for condition."));
      }
    }, 25);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
