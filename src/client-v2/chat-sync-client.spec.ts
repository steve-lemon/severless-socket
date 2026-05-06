import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_CONFIG } from "../core/config.js";
import { ServerRuntime } from "../core/runtime.js";
import { nowMs } from "../core/time.js";
import type { ComparableLogEvent, ServerConfig, SocketAdapter } from "../core/types.js";
import { SessionClientLayer } from "../client-v1/session-layer.js";
import type { ClientDiagnosticLog, ControlMessage, HookEvent, WebSocketLike } from "../client-v1/types.js";
import { ChatSyncClientV2 } from "./chat-sync-client.js";
import { SocketError } from "../core/errors.js";
import type { ChatSyncEvent, ChatSyncMetric, SyncTransportClient } from "./types.js";

test("chat sync client mirrors ordered room items across sessions using tail updates and range sync", async () => {
  const harness = createHarness();
  const sessionLayerA = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    webSocketFactory: harness.createWebSocketFactory()
  });
  const sessionLayerB = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    webSocketFactory: harness.createWebSocketFactory()
  });
  const clientA = new ChatSyncClientV2(sessionLayerA);
  const clientB = new ChatSyncClientV2(sessionLayerB);

  await clientA.watchRoom("room-1");
  await clientB.watchRoom("room-1");

  await clientA.sendMessage("room-1", "hello");
  await clientA.sendMessage("room-1", "world");

  await waitUntil(() => {
    const snapshot = clientB.getRoomSnapshot("room-1");
    return snapshot?.appliedLatestSeq === 2 && snapshot.items.filter((item) => item.state === "confirmed").length === 2;
  }, 2_000);

  const snapshotA = clientA.getRoomSnapshot("room-1");
  const snapshotB = clientB.getRoomSnapshot("room-1");
  assert.ok(snapshotA);
  assert.ok(snapshotB);
  assert.equal(snapshotA.appliedLatestSeq, 2);
  assert.equal(snapshotB.appliedLatestSeq, 2);
  assert.deepEqual(
    snapshotB.items.map((item) => item.text),
    ["hello", "world"]
  );
  assert.deepEqual(
    snapshotB.items.map((item) => item.serverSeq),
    [1, 2]
  );
  assert.ok((snapshotB.items[0]?.sentAtMs ?? 0) > 0);
  assert.ok((snapshotB.items[0]?.receivedAtMs ?? 0) >= (snapshotB.items[0]?.sentAtMs ?? 0));
  assert.ok((snapshotB.items[0]?.deliveryGapMs ?? -1) >= 0);
  assert.ok(
    harness.sentByClient.some(
      (envelope) => envelope.type === "request" && envelope.payload.action === "chat.sync.range"
    )
  );

  clientA.dispose();
  clientB.dispose();
  await sessionLayerA.disconnect();
  await sessionLayerB.disconnect();
});

test("chat sync client can recover sync needs from heartbeat room head hints when tail hook is missed", async () => {
  const harness = createHarness({}, { dropTailHooksForSocketIds: new Set(["loopback-2"]) });
  const sessionLayerA = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    webSocketFactory: harness.createWebSocketFactory(),
    heartbeatIntervalMs: 15,
    heartbeatTimeoutMs: 100
  });
  const sessionLayerB = new SessionClientLayer({
    url: "ws://loopback",
    authToken: "valid-test-token",
    webSocketFactory: harness.createWebSocketFactory(),
    heartbeatIntervalMs: 15,
    heartbeatTimeoutMs: 100
  });
  const syncEvents: ChatSyncEvent[] = [];
  const clientA = new ChatSyncClientV2(sessionLayerA);
  const clientB = new ChatSyncClientV2(sessionLayerB, {
    onSyncEvent: (event) => {
      syncEvents.push(event);
    }
  });

  await clientA.watchRoom("room-hint");
  await clientB.watchRoom("room-hint");
  await clientA.sendMessage("room-hint", "heartbeat-driven");

  await waitUntil(() => {
    const snapshot = clientB.getRoomSnapshot("room-hint");
    return snapshot?.appliedLatestSeq === 1;
  }, 2_000);

  const snapshotB = clientB.getRoomSnapshot("room-hint");
  assert.ok(snapshotB);
  assert.ok((snapshotB.items[0]?.sentAtMs ?? 0) > 0);
  assert.ok((snapshotB.items[0]?.receivedAtMs ?? 0) >= (snapshotB.items[0]?.sentAtMs ?? 0));
  assert.ok((snapshotB.items[0]?.deliveryGapMs ?? -1) >= 0);
  assert.ok(syncEvents.some((event) => event.type === "sync.head_hint_applied" && event.roomId === "room-hint"));
  assert.ok(
    harness.sentByClient.some(
      (envelope) =>
        envelope.type === "request" &&
        envelope.payload.action === "chat.sync.range" &&
        envelope.payload.roomId === "room-hint"
    )
  );

  clientA.dispose();
  clientB.dispose();
  await sessionLayerA.disconnect();
  await sessionLayerB.disconnect();
});

test("chat sync client reconciles optimistic items by clientMessageId", async () => {
  const transport = new FakeSyncTransport();
  const snapshots: Array<{ pending: number; confirmed: number }> = [];
  const client = new ChatSyncClientV2(transport);
  client.onRoomUpdated((snapshot) => {
    snapshots.push({
      pending: snapshot.items.filter((item) => item.state === "pending").length,
      confirmed: snapshot.items.filter((item) => item.state === "confirmed").length
    });
  });

  await client.watchRoom("room-pending");
  const sendPromise = client.sendMessage("room-pending", "draft");

  await waitUntil(() => snapshots.some((snapshot) => snapshot.pending === 1), 1_000);
  transport.resolvePendingSend("room-pending", "draft", 1);

  const confirmed = await sendPromise;
  assert.equal(confirmed.state, "confirmed");

  const latestSnapshot = client.getRoomSnapshot("room-pending");
  assert.ok(latestSnapshot);
  assert.equal(latestSnapshot.items.filter((item) => item.state === "pending").length, 0);
  assert.equal(latestSnapshot.items.filter((item) => item.state === "confirmed").length, 1);
  assert.equal(latestSnapshot.items[0]?.clientMessageId, confirmed.clientMessageId);
  assert.ok((latestSnapshot.items[0]?.sentAtMs ?? 0) > 0);
  assert.ok((latestSnapshot.items[0]?.receivedAtMs ?? 0) >= (latestSnapshot.items[0]?.sentAtMs ?? 0));
  assert.ok((latestSnapshot.items[0]?.deliveryGapMs ?? -1) >= 0);

  client.dispose();
});

test("chat sync client does not stamp live delivery timing onto initial synced history", async () => {
  const transport = new FakeSyncTransport();
  transport.setWatchLatestSeq("room-history", 2);
  const client = new ChatSyncClientV2(transport);

  await client.watchRoom("room-history");
  await waitUntil(() => client.getRoomSnapshot("room-history")?.appliedLatestSeq === 2, 1_000);

  const snapshot = client.getRoomSnapshot("room-history");
  assert.ok(snapshot);
  assert.equal(snapshot.items[0]?.state, "confirmed");
  assert.equal(snapshot.items[0]?.sentAtMs, undefined);
  assert.equal(snapshot.items[0]?.receivedAtMs, undefined);
  assert.equal(snapshot.items[0]?.deliveryGapMs, undefined);

  client.dispose();
});

test("chat sync sender backfills missing earlier sequence items after a newer direct confirmation", async () => {
  const transport = new FakeSyncTransport();
  transport.setWatchLatestSeq("room-gap", 1);
  const client = new ChatSyncClientV2(transport);

  await client.watchRoom("room-gap");
  await waitUntil(() => client.getRoomSnapshot("room-gap")?.appliedLatestSeq === 1, 1_000);

  const sendPromise = client.sendMessage("room-gap", "latest-gap");
  transport.resolvePendingSend("room-gap", "latest-gap", 3);
  await sendPromise;

  await waitUntil(() => client.getRoomSnapshot("room-gap")?.appliedLatestSeq === 3, 2_000);

  const snapshot = client.getRoomSnapshot("room-gap");
  assert.ok(snapshot);
  assert.deepEqual(
    snapshot.items.filter((item) => item.state === "confirmed").map((item) => item.serverSeq),
    [1, 2, 3]
  );
  assert.equal(snapshot.holes.length, 0);
  assert.ok(transport.syncInvocations.filter((roomId) => roomId === "room-gap").length >= 2);

  client.dispose();
});

test("chat sync client measures local display loop timing from send to visible states", async () => {
  const transport = new FakeSyncTransport();
  const metrics: ChatSyncMetric[] = [];
  const syncEvents: ChatSyncEvent[] = [];
  const client = new ChatSyncClientV2(transport, {
    onSyncMetric: (metric) => {
      metrics.push(metric);
    },
    onSyncEvent: (event) => {
      syncEvents.push(event);
    }
  });

  await client.watchRoom("room-loop");
  const sendPromise = client.sendMessage("room-loop", "latency-check");
  await waitUntil(
    () => metrics.some((metric) => metric.name === "message.loop.pending_visible_ms"),
    1_000
  );

  await delay(10);
  transport.resolvePendingSend("room-loop", "latency-check", 1);
  const confirmed = await sendPromise;

  const pendingMetric = metrics.find((metric) => metric.name === "message.loop.pending_visible_ms");
  const confirmedMetric = metrics.find((metric) => metric.name === "message.loop.confirmed_visible_ms");
  assert.ok(pendingMetric);
  assert.ok(confirmedMetric);
  assert.equal(pendingMetric.roomId, "room-loop");
  assert.equal(confirmedMetric.roomId, "room-loop");
  assert.equal(confirmedMetric.tags?.clientMessageId, confirmed.clientMessageId);
  assert.ok(confirmedMetric.value >= pendingMetric.value);
  assert.ok(
    syncEvents.some(
      (event) =>
        event.type === "message.visible" &&
        event.roomId === "room-loop" &&
        event.details?.phase === "pending"
    )
  );
  assert.ok(
    syncEvents.some(
      (event) =>
        event.type === "message.visible" &&
        event.roomId === "room-loop" &&
        event.details?.phase === "confirmed"
    )
  );

  client.dispose();
});

test("chat sync client exposes monitor snapshot updates suitable for realtime UI binding", async () => {
  const transport = new FakeSyncTransport();
  transport.holdNextSync("room-monitor");
  transport.setWatchLatestSeq("room-monitor", 1);
  const optionUpdates: Array<{ reason: string; queueDepth: number; watchedRooms: number }> = [];
  const subscribedUpdates: Array<{ reason: string; activeSyncs: number; pendingOutboundMessages: number }> = [];
  const client = new ChatSyncClientV2(transport, {
    onMonitorUpdate: (update) => {
      optionUpdates.push({
        reason: update.reason,
        queueDepth: update.snapshot.queueDepth,
        watchedRooms: update.snapshot.watchedRooms
      });
    }
  });

  const unsubscribe = client.onMonitorUpdate((update) => {
    subscribedUpdates.push({
      reason: update.reason,
      activeSyncs: update.snapshot.activeSyncs,
      pendingOutboundMessages: update.snapshot.pendingOutboundMessages
    });
  });

  assert.equal(subscribedUpdates[0]?.reason, "lifecycle");
  assert.equal(client.getMonitorSnapshot().watchedRooms, 0);

  await client.watchRoom("room-monitor");
  await waitUntil(() => transport.pendingHeldSyncCount() === 1, 1_000);

  const snapshot = client.getMonitorSnapshot();
  assert.equal(snapshot.watchedRooms, 1);
  assert.equal(snapshot.activeSyncs, 1);
  assert.equal(snapshot.rooms[0]?.roomId, "room-monitor");
  assert.equal(snapshot.rooms[0]?.needsSync, true);
  assert.ok(optionUpdates.some((update) => update.reason === "room-state" && update.watchedRooms >= 1));
  assert.ok(subscribedUpdates.some((update) => update.reason === "scheduler" && update.activeSyncs >= 1));

  transport.releaseHeldSync("room-monitor");
  await waitUntil(() => client.getRoomSnapshot("room-monitor")?.appliedLatestSeq === 1, 2_000);

  const settled = client.getMonitorSnapshot();
  assert.equal(settled.rooms[0]?.needsSync, false);

  unsubscribe();
  client.dispose();
});

test("chat sync auto-demotes inactive room after idle timeout and can re-promote on send", async () => {
  const transport = new FakeSyncTransport();
  const syncEvents: ChatSyncEvent[] = [];
  const client = new ChatSyncClientV2(transport, {
    activeRoomIdleMs: 40,
    onSyncEvent: (event) => {
      syncEvents.push(event);
    }
  });

  await client.watchRoom("room-auto", { priority: 1, isActive: true });
  await waitUntil(
    () =>
      syncEvents.some(
        (event) =>
          event.type === "room.activity_changed" &&
          event.roomId === "room-auto" &&
          event.details?.isActive === false
      ),
    1_000
  );

  const pendingSend = client.sendMessage("room-auto", "wake-up");
  transport.resolvePendingSend("room-auto", "wake-up", 1);
  await pendingSend;

  assert.ok(
    syncEvents.some(
      (event) =>
        event.type === "room.activity_changed" &&
        event.roomId === "room-auto" &&
        event.details?.isActive === true
    )
  );

  client.dispose();
});

test("chat sync scheduler round-robins same-priority rooms", async () => {
  const transport = new FakeSyncTransport();
  const syncEvents: ChatSyncEvent[] = [];
  const client = new ChatSyncClientV2(transport, {
    onSyncEvent: (event) => {
      syncEvents.push(event);
    }
  });

  await client.watchRoom("room-a", { priority: 1 });
  await client.watchRoom("room-b", { priority: 1 });

  transport.emitHook({
    hook: "chat.tail.updated",
    key: "room-a",
    data: { roomId: "room-a", latestSeq: 2 }
  });
  transport.emitHook({
    hook: "chat.tail.updated",
    key: "room-b",
    data: { roomId: "room-b", latestSeq: 1 }
  });

  await waitUntil(() => transport.syncInvocations.length >= 3, 1_000);

  const startedRooms = syncEvents.filter((event) => event.type === "sync.started").map((event) => event.roomId);
  assert.deepEqual(startedRooms.slice(0, 3), ["room-a", "room-b", "room-a"]);

  client.dispose();
});

test("chat sync scheduler applies backoff after throttle-like sync failure and retries later", async () => {
  const transport = new FakeSyncTransport();
  const syncEvents: ChatSyncEvent[] = [];
  const client = new ChatSyncClientV2(transport, {
    initialSyncBackoffMs: 20,
    maxSyncBackoffMs: 40,
    syncBatchSize: 8,
    onSyncEvent: (event) => {
      syncEvents.push(event);
    }
  });

  await client.watchRoom("room-throttle", { priority: 1 });
  transport.failNextSyncWithTimeout("room-throttle");
  transport.emitHook({
    hook: "chat.tail.updated",
    key: "room-throttle",
    data: { roomId: "room-throttle", latestSeq: 1 }
  });

  await waitUntil(() => syncEvents.some((event) => event.type === "sync.backoff_scheduled"), 1_000);
  await waitUntil(() => {
    const snapshot = client.getRoomSnapshot("room-throttle");
    return snapshot?.appliedLatestSeq === 1;
  }, 2_000);

  assert.ok(syncEvents.some((event) => event.type === "sync.failed" && event.roomId === "room-throttle"));
  assert.ok(syncEvents.some((event) => event.type === "sync.backoff_scheduled" && event.roomId === "room-throttle"));
  assert.ok(syncEvents.some((event) => event.type === "sync.completed" && event.roomId === "room-throttle"));
  assert.ok(transport.syncInvocations.filter((roomId) => roomId === "room-throttle").length >= 2);

  client.dispose();
});

test("chat sync defers background room catch-up until freshness budget is exceeded", async () => {
  const transport = new FakeSyncTransport();
  const client = new ChatSyncClientV2(transport, {
    backgroundFreshnessBudgetMs: 80
  });

  await client.watchRoom("room-background", { priority: 3, isActive: false });
  transport.emitHook({
    hook: "chat.tail.updated",
    key: "room-background",
    data: { roomId: "room-background", latestSeq: 1 }
  });

  await delay(30);
  assert.equal(transport.syncInvocations.filter((roomId) => roomId === "room-background").length, 0);

  await waitUntil(() => {
    const snapshot = client.getRoomSnapshot("room-background");
    return snapshot?.appliedLatestSeq === 1;
  }, 2_000);

  client.dispose();
});

test("chat sync prioritizes fresh latest updates over older backlog work", async () => {
  const transport = new FakeSyncTransport();
  transport.setWatchLatestSeq("room-backlog", 2);
  transport.holdNextSync("room-backlog");
  const syncEvents: ChatSyncEvent[] = [];
  const client = new ChatSyncClientV2(transport, {
    maxConcurrentSyncs: 1,
    onSyncEvent: (event) => {
      syncEvents.push(event);
    }
  });

  await client.watchRoom("room-backlog", { priority: 2 });
  await waitUntil(() => syncEvents.filter((event) => event.type === "sync.started").length >= 1, 1_000);
  await waitUntil(() => transport.pendingHeldSyncCount() === 1, 1_000);

  await client.watchRoom("room-fresh", { priority: 4 });
  transport.emitHook({
    hook: "chat.tail.updated",
    key: "room-fresh",
    data: { roomId: "room-fresh", latestSeq: 1 }
  });

  transport.releaseHeldSync("room-backlog");

  await waitUntil(() => syncEvents.filter((event) => event.type === "sync.started").length >= 2, 2_000);

  const startedRooms = syncEvents.filter((event) => event.type === "sync.started").map((event) => event.roomId);
  assert.deepEqual(startedRooms.slice(0, 2), ["room-backlog", "room-fresh"]);
  const freshStart = syncEvents.find((event) => event.type === "sync.started" && event.roomId === "room-fresh");
  assert.equal(freshStart?.priority, 0);

  client.dispose();
});

test("chat sync can run multiple room syncs concurrently when configured", async () => {
  const transport = new FakeSyncTransport();
  transport.setWatchLatestSeq("room-concurrent-a", 1);
  transport.setWatchLatestSeq("room-concurrent-b", 1);
  transport.holdNextSync("room-concurrent-a");
  transport.holdNextSync("room-concurrent-b");
  const syncEvents: ChatSyncEvent[] = [];
  const client = new ChatSyncClientV2(transport, {
    maxConcurrentSyncs: 2,
    onSyncEvent: (event) => {
      syncEvents.push(event);
    }
  });

  await Promise.all([
    client.watchRoom("room-concurrent-a", { priority: 1 }),
    client.watchRoom("room-concurrent-b", { priority: 1 })
  ]);

  await waitUntil(() => transport.pendingHeldSyncCount() === 2, 1_000);

  const startedRooms = syncEvents.filter((event) => event.type === "sync.started").map((event) => event.roomId);
  assert.deepEqual(startedRooms.slice(0, 2).sort(), ["room-concurrent-a", "room-concurrent-b"]);

  transport.releaseHeldSync("room-concurrent-a");
  transport.releaseHeldSync("room-concurrent-b");
  await waitUntil(() => {
    const a = client.getRoomSnapshot("room-concurrent-a");
    const b = client.getRoomSnapshot("room-concurrent-b");
    return a?.appliedLatestSeq === 1 && b?.appliedLatestSeq === 1;
  }, 2_000);

  client.dispose();
});

test("chat sync exposes scheduler metrics for queue depth and active syncs", async () => {
  const transport = new FakeSyncTransport();
  transport.setWatchLatestSeq("room-metric", 1);
  transport.holdNextSync("room-metric");
  const metrics: ChatSyncMetric[] = [];
  const client = new ChatSyncClientV2(transport, {
    onSyncMetric: (metric) => {
      metrics.push(metric);
    }
  });

  await client.watchRoom("room-metric", { priority: 1 });
  await waitUntil(() => transport.pendingHeldSyncCount() === 1, 1_000);

  assert.ok(metrics.some((metric) => metric.name === "scheduler.queue_depth" && metric.value >= 1));
  assert.ok(metrics.some((metric) => metric.name === "scheduler.active_syncs" && metric.value >= 1));

  transport.releaseHeldSync("room-metric");
  await waitUntil(() => {
    const snapshot = client.getRoomSnapshot("room-metric");
    return snapshot?.appliedLatestSeq === 1;
  }, 2_000);

  client.dispose();
});

test("chat sync emits diagnostic logs for deferred and resumed synchronization", async () => {
  const transport = new FakeSyncTransport();
  const logs: ClientDiagnosticLog[] = [];
  const client = new ChatSyncClientV2(transport, {
    detailedLogging: true,
    logger: (entry) => logs.push(entry),
    backgroundFreshnessBudgetMs: 60
  });

  await client.watchRoom("room-log", { priority: 3, isActive: false });
  transport.emitHook({
    hook: "chat.tail.updated",
    key: "room-log",
    data: { roomId: "room-log", latestSeq: 1 }
  });

  await waitUntil(() => logs.some((entry) => entry.event === "sync.deferred_by_freshness_budget"), 1_000);
  await waitUntil(() => {
    const snapshot = client.getRoomSnapshot("room-log");
    return snapshot?.appliedLatestSeq === 1;
  }, 2_000);

  assert.ok(logs.some((entry) => entry.level === "info" && entry.event === "room.watched"));
  assert.ok(logs.some((entry) => entry.level === "debug" && entry.event === "tail.hook.received"));
  assert.ok(logs.some((entry) => entry.level === "debug" && entry.event === "sync.deferred_by_freshness_budget"));
  assert.ok(logs.some((entry) => entry.level === "info" && entry.event === "sync.started"));
  assert.ok(logs.some((entry) => entry.level === "info" && entry.event === "sync.completed"));

  client.dispose();
});

function createHarness(
  overrides: Partial<ServerConfig> = {},
  behavior: {
    dropTailHooksForSocketIds?: Set<string>;
  } = {}
) {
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
            const parsed = JSON.parse(payload) as { type?: string; payload?: { hook?: string } };
            if (
              behavior.dropTailHooksForSocketIds?.has(socketId) &&
              parsed.type === "business.hook" &&
              parsed.payload?.hook === "chat.tail.updated"
            ) {
              return;
            }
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

  receive(payload: string): void {
    this.onmessage?.({ data: payload });
  }

  serverClose(code: number, reason: string): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

class FakeSyncTransport implements SyncTransportClient {
  private hookListener?: (hook: HookEvent) => void;
  private controlListener?: (message: ControlMessage) => void;
  private readonly roomLatestSeq = new Map<string, number>();
  readonly syncInvocations: string[] = [];
  private readonly pendingSendResolvers = new Map<
    string,
    { roomId: string; text: string; clientMessageId: string; resolve: (value: unknown) => void }
  >();
  private readonly failingSyncRooms = new Set<string>();
  private readonly heldSyncResolvers = new Map<string, () => void>();
  private readonly heldSyncRooms = new Set<string>();

  async invoke<TResponse>(action: string, payload: Record<string, unknown>): Promise<TResponse> {
    if (action === "chat.watch") {
      const roomId = String(payload.roomId);
      return {
        roomId,
        latestSeq: this.roomLatestSeq.get(roomId) ?? 0,
        watched: true
      } as TResponse;
    }

    if (action === "chat.send") {
      const roomId = String(payload.roomId);
      const text = String(payload.text);
      const clientMessageId = String(payload.clientMessageId);
      return await new Promise<TResponse>((resolve) => {
        this.pendingSendResolvers.set(clientMessageId, {
          roomId,
          text,
          clientMessageId,
          resolve: resolve as (value: unknown) => void
        });
      });
    }

    if (action === "chat.sync.range") {
      const roomId = String(payload.roomId);
      const fromSeq = Number(payload.fromSeq);
      this.syncInvocations.push(roomId);
      if (this.heldSyncRooms.has(roomId)) {
        await new Promise<void>((resolve) => {
          this.heldSyncResolvers.set(roomId, resolve);
        });
        this.heldSyncResolvers.delete(roomId);
        this.heldSyncRooms.delete(roomId);
      }
      if (this.failingSyncRooms.has(roomId)) {
        this.failingSyncRooms.delete(roomId);
        throw new SocketError("REQUEST_TIMEOUT", {
          functionName: "FakeSyncTransport.invoke",
          message: `Synthetic throttle while syncing ${roomId}.`
        });
      }
      const latestSeq = this.roomLatestSeq.get(roomId) ?? 1;
      return {
        roomId,
        latestSeq,
        hasMore: fromSeq < latestSeq,
        nextFromSeq: fromSeq + 1,
        items: [
          {
            id: `${roomId}-${fromSeq}`,
            type: "chat-message",
            roomId,
            serverSeq: fromSeq,
            clientMessageId: `${roomId}-${fromSeq}`,
            authorId: roomId === "room-a" ? "user-a" : "user-b",
            text: roomId === "room-a" ? `a-${fromSeq}` : `${roomId}-${fromSeq}`,
            createdAt: nowMs()
          }
        ]
      } as TResponse;
    }

    throw new Error(`Unsupported action: ${action}`);
  }

  onHook(listener: (hook: HookEvent) => void): () => void {
    this.hookListener = listener;
    return () => {
      this.hookListener = undefined;
    };
  }

  onControlMessage(listener: (message: ControlMessage) => void): () => void {
    this.controlListener = listener;
    return () => {
      this.controlListener = undefined;
    };
  }

  emitHook(hook: HookEvent): void {
    this.hookListener?.(hook);
  }

  emitControlMessage(message: ControlMessage): void {
    this.controlListener?.(message);
  }

  resolvePendingSend(roomId: string, text: string, serverSeq: number): void {
    const pending = [...this.pendingSendResolvers.values()].find(
      (entry) => entry.roomId === roomId && entry.text === text
    );
    assert.ok(pending);
    this.pendingSendResolvers.delete(pending.clientMessageId);
    this.roomLatestSeq.set(roomId, serverSeq);
    pending.resolve({
      id: `${roomId}-${serverSeq}`,
      type: "chat-message",
      roomId,
      serverSeq,
      clientMessageId: pending.clientMessageId,
      authorId: "self",
      text,
      createdAt: nowMs()
    });
  }

  failNextSyncWithTimeout(roomId: string): void {
    this.failingSyncRooms.add(roomId);
  }

  holdNextSync(roomId: string): void {
    this.heldSyncRooms.add(roomId);
  }

  releaseHeldSync(roomId: string): void {
    this.heldSyncResolvers.get(roomId)?.();
  }

  pendingHeldSyncCount(): number {
    return this.heldSyncResolvers.size;
  }

  setWatchLatestSeq(roomId: string, latestSeq: number): void {
    this.roomLatestSeq.set(roomId, latestSeq);
  }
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
    }, 20);
  });
}

function delay(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, timeoutMs);
  });
}
