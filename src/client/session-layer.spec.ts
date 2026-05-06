import assert from "node:assert/strict";
import test from "node:test";

import { nowMs } from "../core/time.js";
import { ProfileServiceClient } from "./profile-client.js";
import { SessionClientLayer } from "./session-layer.js";
import type { ClientDiagnosticLog, SessionMetric, SessionMonitorEvent, WebSocketLike } from "./types.js";

class FakeWebSocket implements WebSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string | ArrayBuffer | Uint8Array }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: Event | Error) => void) | null = null;
  readonly sent: string[] = [];
  readonly closes: Array<{ code?: number; reason?: string }> = [];

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closes.push({ code, reason });
    this.onclose?.({ code: code ?? 1000, reason: reason ?? "" });
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  message(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

test("session layer fails with CONNECTION_TIMEOUT when socket open is delayed too long", async () => {
  const socket = new FakeWebSocket();
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    connectTimeoutMs: 20,
    webSocketFactory: () => socket
  });

  await assert.rejects(layer.connect(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /^408 CONNECTION_TIMEOUT - /);
    return true;
  });

  assert.equal(socket.closes[0]?.reason, "connection_timeout");
});

test("session layer fails with HANDSHAKE_TIMEOUT when session ack never arrives", async () => {
  const socket = new FakeWebSocket();
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    connectTimeoutMs: 50,
    handshakeTimeoutMs: 20,
    webSocketFactory: () => socket
  });

  const connectPromise = layer.connect();
  socket.open();
  socket.message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });

  await assert.rejects(connectPromise, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /^408 HANDSHAKE_TIMEOUT - /);
    return true;
  });

  assert.equal(socket.closes[0]?.reason, "handshake_timeout");
});

test("session layer ignores duplicate business hooks by messageId", async () => {
  const socket = new FakeWebSocket();
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    webSocketFactory: () => socket
  });
  const hooks: string[] = [];
  layer.onHook((hook) => {
    hooks.push(hook.hook);
  });

  const connectPromise = layer.connect();
  socket.open();
  socket.message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  socket.message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await connectPromise;

  socket.message({
    type: "business.hook",
    sessionId: "sess-1",
    messageId: "hook-1",
    payload: {
      hook: "profile.updated",
      key: "profile-1",
      data: { id: "profile-1" }
    }
  });
  socket.message({
    type: "business.hook",
    sessionId: "sess-1",
    messageId: "hook-1",
    payload: {
      hook: "profile.updated",
      key: "profile-1",
      data: { id: "profile-1" }
    }
  });

  assert.deepEqual(hooks, ["profile.updated"]);
  await layer.disconnect();
});

test("session layer resumes the previous session on reconnect with a new connection", async () => {
  const sockets = [new FakeWebSocket(), new FakeWebSocket()];
  let socketIndex = 0;
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    webSocketFactory: () => sockets[socketIndex++] as FakeWebSocket
  });

  const firstConnect = layer.connect();
  sockets[0].open();
  sockets[0].message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  sockets[0].message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await firstConnect;

  sockets[0].close(4000, "network_drop");
  await delay(5);

  sockets[1].open();
  sockets[1].message({
    type: "server.ready",
    messageId: "ready-2",
    payload: { connectionId: "conn-2", serverTime: 2000 }
  });
  sockets[1].message({
    type: "session.resumed",
    sessionId: "sess-1",
    messageId: "sess-resumed-1",
    payload: { sessionId: "sess-1", resumed: true, expiresInMs: 1_000, serverTime: 2001 }
  });
  await waitUntil(() => layer.getSnapshot().connectionId === "conn-2");

  const firstResumeEnvelope = JSON.parse(sockets[1].sent[0] ?? "{}") as Record<string, unknown>;
  assert.equal(firstResumeEnvelope.type, "session.resume");
  assert.equal(firstResumeEnvelope.sessionId, "sess-1");
  assert.equal(layer.getSnapshot().connected, true);
  await layer.disconnect();
});

test("session layer can force-close the active connection and reconnect with a new connection id", async () => {
  const sockets = [new FakeWebSocket(), new FakeWebSocket()];
  let socketIndex = 0;
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    webSocketFactory: () => sockets[socketIndex++] as FakeWebSocket
  });

  const firstConnect = layer.connect();
  sockets[0].open();
  sockets[0].message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  sockets[0].message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await firstConnect;

  assert.equal(layer.forceCloseConnection({ reason: "demo_force_close" }), true);
  await waitUntil(() => sockets[0].closes.some((entry) => entry.reason === "demo_force_close"));

  sockets[1].open();
  sockets[1].message({
    type: "server.ready",
    messageId: "ready-2",
    payload: { connectionId: "conn-2", serverTime: 2000 }
  });
  sockets[1].message({
    type: "session.resumed",
    sessionId: "sess-1",
    messageId: "sess-resumed-1",
    payload: { sessionId: "sess-1", resumed: true, expiresInMs: 1_000, serverTime: 2001 }
  });

  await waitUntil(() => layer.getSnapshot().connectionId === "conn-2");
  assert.equal(layer.getSnapshot().sessionId, "sess-1");
  assert.equal(layer.getSnapshot().connected, true);
  await layer.disconnect();
});

test("session layer closes stale connections when pong is missing", async () => {
  const socket = new FakeWebSocket();
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    heartbeatIntervalMs: 10,
    heartbeatTimeoutMs: 10,
    webSocketFactory: () => socket
  });

  const connectPromise = layer.connect();
  socket.open();
  socket.message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  socket.message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await connectPromise;

  await waitUntil(() => socket.sent.some((entry) => JSON.parse(entry).type === "ping"));
  await waitUntil(() => socket.closes.some((entry) => entry.reason === "pong_timeout"));

  assert.equal(layer.getSnapshot().connected, false);
  await layer.disconnect();
});

test("retryable getProfile recovers from timeout by reconnecting and resending the request", async () => {
  const sockets = [new FakeWebSocket(), new FakeWebSocket()];
  let socketIndex = 0;
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    requestTimeoutMs: 20,
    recoveryTimeoutMs: 200,
    webSocketFactory: () => sockets[socketIndex++] as FakeWebSocket
  });
  const client = new ProfileServiceClient(layer);

  const connectPromise = layer.connect();
  sockets[0].open();
  sockets[0].message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  sockets[0].message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await connectPromise;

  const getProfilePromise = client.getProfile("profile-1");
  await waitUntil(() => sockets[0].sent.some((entry) => JSON.parse(entry).type === "request"));
  await waitUntil(() => sockets[0].closes.some((entry) => entry.reason === "request_timeout_recovery"));

  sockets[1].open();
  sockets[1].message({
    type: "server.ready",
    messageId: "ready-2",
    payload: { connectionId: "conn-2", serverTime: 2000 }
  });
  sockets[1].message({
    type: "session.resumed",
    sessionId: "sess-1",
    messageId: "sess-resumed-1",
    payload: { sessionId: "sess-1", resumed: true, expiresInMs: 1_000, serverTime: 2001 }
  });
  await waitUntil(() => sockets[1].sent.some((entry) => JSON.parse(entry).type === "request"));

  sockets[1].message({
    type: "response",
    sessionId: "sess-1",
    requestId: JSON.parse(sockets[1].sent.find((entry) => JSON.parse(entry).type === "request") ?? "{}").requestId,
    messageId: "response-1",
    payload: {
      serverTime: 2002,
      data: {
        id: "profile-1",
        type: "profile",
        displayName: "alice"
      }
    }
  });
  sockets[1].message({
    type: "response",
    sessionId: "sess-1",
    requestId: JSON.parse(sockets[1].sent.find((entry) => JSON.parse(entry).type === "request") ?? "{}").requestId,
    messageId: "response-1",
    payload: {
      serverTime: 2003,
      data: {
        id: "profile-1",
        type: "profile",
        displayName: "alice"
      }
    }
  });

  const profile = await getProfilePromise;
  assert.equal(profile.id, "profile-1");
  assert.equal(profile.displayName, "alice");
  assert.equal(layer.getSnapshot().connectionId, "conn-2");
  await layer.disconnect();
});

test("retryable getProfile fails when recovery window is exceeded", async () => {
  const sockets = [new FakeWebSocket(), new FakeWebSocket(), new FakeWebSocket()];
  let socketIndex = 0;
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    requestTimeoutMs: 20,
    recoveryTimeoutMs: 60,
    connectTimeoutMs: 20,
    handshakeTimeoutMs: 20,
    webSocketFactory: () => sockets[socketIndex++] as FakeWebSocket
  });
  const client = new ProfileServiceClient(layer);

  const connectPromise = layer.connect();
  sockets[0].open();
  sockets[0].message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  sockets[0].message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await connectPromise;

  const getProfilePromise = client.getProfile("profile-1").catch((error: unknown) => error);
  await waitUntil(() => sockets[0].closes.some((entry) => entry.reason === "request_timeout_recovery"));
  sockets[1].open();
  sockets[1].message({
    type: "server.ready",
    messageId: "ready-2",
    payload: { connectionId: "conn-2", serverTime: 2000 }
  });
  await waitUntil(() => sockets[1].closes.some((entry) => entry.reason === "handshake_timeout"));

  const error = await getProfilePromise;
  assert.ok(error instanceof Error);
  assert.match(error.message, /^408 REQUEST_TIMEOUT - Request recovery window exceeded: profile\.get @invoke\(\)$/);

  await layer.disconnect();
});

test("session layer emits monitoring callbacks for connection and request lifecycle", async () => {
  const socket = new FakeWebSocket();
  const events: SessionMonitorEvent[] = [];
  const metrics: SessionMetric[] = [];
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    onEvent: (event) => events.push(event),
    onMetric: (metric) => metrics.push(metric),
    webSocketFactory: () => socket
  });

  const connectPromise = layer.connect();
  socket.open();
  socket.message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  socket.message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await connectPromise;

  const requestPromise = layer.invoke("profile.get", { id: "profile-1" });
  await waitUntil(() => socket.sent.some((entry) => JSON.parse(entry).type === "request"));
  const requestEnvelope = JSON.parse(socket.sent.find((entry) => JSON.parse(entry).type === "request") ?? "{}");
  await delay(0);
  socket.message({
    type: "response",
    sessionId: "sess-1",
    requestId: requestEnvelope.requestId,
    messageId: "response-1",
    payload: {
      serverTime: 1002,
      data: { id: "profile-1", type: "profile", displayName: "alice", updatedAt: 1002 }
    }
  });
  await requestPromise;

  assert.ok(events.some((event) => event.type === "connect.started"));
  assert.ok(events.some((event) => event.type === "connect.succeeded"));
  assert.ok(events.some((event) => event.type === "handshake.started"));
  assert.ok(events.some((event) => event.type === "handshake.succeeded"));
  assert.ok(events.some((event) => event.type === "request.started"));
  assert.ok(events.some((event) => event.type === "request.succeeded"));
  assert.ok(metrics.some((metric) => metric.name === "connect.latency_ms"));
  assert.ok(metrics.some((metric) => metric.name === "handshake.latency_ms"));
  assert.ok(metrics.some((metric) => metric.name === "request.duration_ms"));

  await layer.disconnect();
});

test("session layer emits duplicate monitoring metrics when ignoring duplicate messages", async () => {
  const socket = new FakeWebSocket();
  const events: SessionMonitorEvent[] = [];
  const metrics: SessionMetric[] = [];
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    onEvent: (event) => events.push(event),
    onMetric: (metric) => metrics.push(metric),
    webSocketFactory: () => socket
  });

  const connectPromise = layer.connect();
  socket.open();
  socket.message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  socket.message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await connectPromise;

  socket.message({
    type: "business.hook",
    sessionId: "sess-1",
    messageId: "dup-1",
    payload: { hook: "profile.updated", key: "profile-1", data: { id: "profile-1" } }
  });
  socket.message({
    type: "business.hook",
    sessionId: "sess-1",
    messageId: "dup-1",
    payload: { hook: "profile.updated", key: "profile-1", data: { id: "profile-1" } }
  });

  assert.ok(events.some((event) => event.type === "message.duplicate_ignored"));
  assert.ok(metrics.some((metric) => metric.name === "duplicate_message_count" && metric.value >= 1));

  await layer.disconnect();
});

test("session layer emits diagnostic logs when detailed logging is enabled", async () => {
  const socket = new FakeWebSocket();
  const logs: ClientDiagnosticLog[] = [];
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    detailedLogging: true,
    logger: (entry) => logs.push(entry),
    webSocketFactory: () => socket
  });

  const connectPromise = layer.connect();
  socket.open();
  socket.message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  socket.message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await connectPromise;

  const requestPromise = layer.invoke("profile.get", { id: "profile-1" });
  await waitUntil(() => socket.sent.some((entry) => JSON.parse(entry).type === "request"));
  const requestEnvelope = JSON.parse(socket.sent.find((entry) => JSON.parse(entry).type === "request") ?? "{}");
  socket.message({
    type: "response",
    sessionId: "sess-1",
    requestId: requestEnvelope.requestId,
    messageId: "response-1",
    payload: {
      serverTime: 1002,
      data: { id: "profile-1", type: "profile", displayName: "alice", updatedAt: 1002 }
    }
  });
  await requestPromise;

  assert.ok(logs.some((entry) => entry.level === "info" && entry.event === "connect.started"));
  assert.ok(logs.some((entry) => entry.level === "debug" && entry.event === "handshake.sent"));
  assert.ok(logs.some((entry) => entry.level === "info" && entry.event === "request.started"));
  assert.ok(logs.some((entry) => entry.level === "info" && entry.event === "request.succeeded"));

  await layer.disconnect();
});

test("session layer suppresses debug diagnostic logs when detailed logging is disabled", async () => {
  const socket = new FakeWebSocket();
  const logs: ClientDiagnosticLog[] = [];
  const layer = new SessionClientLayer({
    url: "ws://fake",
    authToken: "token",
    reconnect: false,
    detailedLogging: false,
    logger: (entry) => logs.push(entry),
    webSocketFactory: () => socket
  });

  const connectPromise = layer.connect();
  socket.open();
  socket.message({
    type: "server.ready",
    messageId: "ready-1",
    payload: { connectionId: "conn-1", serverTime: 1000 }
  });
  socket.message({
    type: "session.created",
    sessionId: "sess-1",
    messageId: "sess-created-1",
    payload: { sessionId: "sess-1", resumed: false, expiresInMs: 1_000, serverTime: 1001 }
  });
  await connectPromise;

  socket.message({
    type: "business.hook",
    sessionId: "sess-1",
    messageId: "dup-1",
    payload: { hook: "profile.updated", key: "profile-1", data: { id: "profile-1" } }
  });
  socket.message({
    type: "business.hook",
    sessionId: "sess-1",
    messageId: "dup-1",
    payload: { hook: "profile.updated", key: "profile-1", data: { id: "profile-1" } }
  });

  assert.ok(logs.some((entry) => entry.level === "warn" && entry.event === "message.duplicate_ignored"));
  assert.equal(logs.some((entry) => entry.level === "debug"), false);

  await layer.disconnect();
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitUntil(predicate: () => boolean, timeoutMs = 200): Promise<void> {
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
    }, 5);
  });
}
