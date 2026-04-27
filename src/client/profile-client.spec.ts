import assert from "node:assert/strict";
import type { ChildProcessByStdio } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import type { Readable } from "node:stream";

import { ProfileServiceClient } from "./profile-client.js";
import { SessionClientLayer } from "./session-layer.js";
import { createNodeWebSocketFactory } from "./node-websocket.js";
import type { Profile } from "../domain/profile.js";

const HOST = "127.0.0.1";
const PORT = 8793;
const URL = `ws://${HOST}:${PORT}/ws`;

test("profile client separates session layer from business API and returns async profile responses", async () => {
  const server = await startMockServer();

  try {
    const sessionLayer = new SessionClientLayer({
      url: URL,
      authToken: "valid-test-token",
      webSocketFactory: createNodeWebSocketFactory()
    });
    const client = new ProfileServiceClient(sessionLayer);

    const updated = await client.setProfile("profile-1", {
      displayName: "alice",
      bio: "hello"
    });
    const loaded = await client.getProfile("profile-1");

    assert.equal(updated.id, "profile-1");
    assert.equal(updated.displayName, "alice");
    assert.equal(loaded.bio, "hello");
    assert.equal(sessionLayer.getSnapshot().connected, true);
    assert.ok(sessionLayer.getSnapshot().sessionId);

    await sessionLayer.disconnect();
  } finally {
    stopProcess(server);
  }
});

test("profile client can receive server-driven business hooks via onHook", async () => {
  const server = await startMockServer();

  try {
    const sessionLayer = new SessionClientLayer({
      url: URL,
      authToken: "valid-test-token",
      webSocketFactory: createNodeWebSocketFactory()
    });
    const client = new ProfileServiceClient(sessionLayer);
    const receivedHooks: Array<{ hook: string; data: Profile }> = [];

    const unsubscribe = client.onHook((hook) => {
      receivedHooks.push({ hook: hook.hook, data: hook.data });
    });

    await client.setProfile("profile-2", {
      displayName: "bob"
    });

    await waitUntil(() => receivedHooks.length > 0, 2_000);
    assert.equal(receivedHooks[0]?.hook, "profile.updated");
    assert.equal(receivedHooks[0]?.data.id, "profile-2");
    assert.equal(receivedHooks[0]?.data.displayName, "bob");

    unsubscribe();
    await sessionLayer.disconnect();
  } finally {
    stopProcess(server);
  }
});

async function startMockServer(): Promise<ChildProcessByStdio<null, Readable, Readable>> {
  const child = spawn("node", ["dist/mock-server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      MOCK_SERVER_HOST: HOST,
      MOCK_SERVER_PORT: String(PORT)
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let started = false;
  child.stdout.setEncoding("utf8");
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

function stopProcess(child: ChildProcessByStdio<null, Readable, Readable>): void {
  if (!child.killed) {
    child.kill("SIGTERM");
  }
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
