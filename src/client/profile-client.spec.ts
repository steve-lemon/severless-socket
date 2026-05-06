import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_CONFIG } from "../core/config.js";
import { ServerRuntime } from "../core/runtime.js";
import type { ComparableLogEvent, ServerConfig, SocketAdapter } from "../core/types.js";
import type { Profile } from "../domain/profile.js";
import { MockFaultClient } from "./mock-faults.js";
import { ProfileServiceClient } from "./profile-client.js";
import { SessionClientLayer } from "./session-layer.js";
import type { WebSocketLike } from "./types.js";

test("profile client separates session layer from business API and returns async profile responses", async () => {
  const harness = createHarness();
  const sessionLayer = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    webSocketFactory: harness.createWebSocketFactory()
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
});

test("profile client can receive server-driven business hooks via onHook", async () => {
  const harness = createHarness();
  const sessionLayer = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    webSocketFactory: harness.createWebSocketFactory()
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
});

test("profile client uploads oversized thumbnail data by chunk and finalizes it into a complete profile", async () => {
  const harness = createHarness({
    maxPacketBytes: 4096,
    chunkPayloadBytes: 1024
  });
  const sessionLayer = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    webSocketFactory: harness.createWebSocketFactory()
  });
  const client = new ProfileServiceClient(sessionLayer);
  const thumbnailData = "가".repeat(2500);

  const updated = await client.setProfile("profile-large", {
    displayName: "large-user",
    thumbnail: {
      contentType: "image/png",
      data: thumbnailData,
      byteLength: Buffer.byteLength(thumbnailData, "utf8")
    },
    bio: "has thumbnail"
  });

  assert.equal(updated.id, "profile-large");
  assert.equal(updated.thumbnail?.contentType, "image/png");
  assert.equal(updated.thumbnail?.data, thumbnailData);
  assert.equal(updated.thumbnail?.byteLength, Buffer.byteLength(thumbnailData, "utf8"));
  assert.ok((updated.thumbnail?.receivedFiles?.length ?? 0) > 1);

  const loaded = await client.getProfile("profile-large");
  assert.equal(loaded.thumbnail?.data, thumbnailData);
  assert.deepEqual(loaded.thumbnail?.receivedFiles, updated.thumbnail?.receivedFiles);
  assert.ok(harness.sentByClient.some((payload) => payload.type === "chunk.send"));

  await sessionLayer.disconnect();
});

test("mock fault utility can set, inspect, and clear connection-scoped fault profiles", async () => {
  const harness = createHarness();
  const sessionLayer = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    webSocketFactory: harness.createWebSocketFactory()
  });
  const faults = new MockFaultClient(sessionLayer);

  await sessionLayer.connect();

  const initial = await faults.get();
  assert.equal(initial.outboundDelayMs, 0);
  assert.equal(initial.dropNextPongCount, 0);
  assert.equal(initial.dropNextTailHookCount, 0);

  const updated = await faults.set({
    outboundDelayMs: 120,
    dropNextPongCount: 1,
    dropNextTailHookCount: 2,
    closeOnNextRequest: {
      code: 4017,
      reason: "fault_close"
    }
  });
  assert.equal(updated.outboundDelayMs, 120);
  assert.equal(updated.dropNextPongCount, 1);
  assert.equal(updated.dropNextTailHookCount, 2);
  assert.equal(updated.closeOnNextRequest?.code, 4017);
  assert.equal(updated.closeOnNextRequest?.reason, "fault_close");

  const cleared = await faults.clear();
  assert.equal(cleared.outboundDelayMs, 0);
  assert.equal(cleared.dropNextPongCount, 0);
  assert.equal(cleared.dropNextTailHookCount, 0);
  assert.equal(cleared.closeOnNextRequest, undefined);

  await sessionLayer.disconnect();
});

test("mock fault utility can force-close the next business request on the active connection", async () => {
  const harness = createHarness();
  const sessionLayer = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    reconnect: false,
    requestTimeoutMs: 200,
    webSocketFactory: harness.createWebSocketFactory()
  });
  const faults = new MockFaultClient(sessionLayer);

  await sessionLayer.connect();
  await faults.set({
    closeOnNextRequest: {
      code: 4018,
      reason: "fault_next_request_close"
    }
  });

  await assert.rejects(
    sessionLayer.invoke("echo", {
      action: "echo",
      data: "will-close"
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^409 CONNECTION_CLOSED - /);
      return true;
    }
  );
  assert.equal(sessionLayer.getSnapshot().connected, false);

  await sessionLayer.disconnect();
});

function createHarness(overrides: Partial<ServerConfig> = {}) {
  let nextId = 1;
  const sentByClient: Array<{ type?: string; payload: Record<string, unknown> }> = [];
  const logger = {
    log(_event: ComparableLogEvent): void {}
  };
  const runtime = new ServerRuntime(
    {
      ...DEFAULT_CONFIG,
      heartbeatAckDelayMs: 1,
      cleanupIntervalMs: 60_000,
      ...overrides
    },
    { logger }
  );

  return {
    sentByClient,
    createWebSocketFactory: () => {
      return () => {
        const socketId = `loopback-${nextId++}`;
        const socket = new LoopbackWebSocket((serialized) => {
          const parsed = JSON.parse(serialized) as { type?: string; payload: Record<string, unknown> };
          sentByClient.push(parsed);
          void runtime.handleIncoming(socketId, serialized);
        }, () => {
          runtime.closeConnection(socketId, 1000, "client_disconnect");
        });

        const adapter: SocketAdapter = {
          id: socketId,
          remoteAddress: "loopback",
          get isOpen() {
            return socket.readyState === 1;
          },
          send(payload: string): void {
            socket.receive(payload);
          },
          close(code: number, reason: string): void {
            socket.serverClose(code, reason);
          }
        };

        queueMicrotask(() => {
          socket.readyState = 1;
          runtime.openConnection(adapter);
          socket.onopen?.();
        });

        return socket;
      };
    }
  };
}

class LoopbackWebSocket implements WebSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string | ArrayBuffer | Uint8Array }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: Event | Error) => void) | null = null;

  constructor(
    private readonly sendToServer: (payload: string) => void,
    private readonly notifyClientClose: () => void
  ) {}

  send(data: string): void {
    this.sendToServer(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.notifyClientClose();
    this.onclose?.({ code: code ?? 1000, reason: reason ?? "" });
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(payload: string): void {
    this.onmessage?.({ data: payload });
  }

  serverClose(code: number, reason: string): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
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
