import { nowMs } from "../core/time.js";
import { SocketError } from "../core/errors.js";
import type { ChatMessage } from "../domain/chat.js";
import type { ClientDiagnosticLog, HookEvent } from "../client-v1/types.js";
import { createRequestId } from "../client-v1/runtime.js";
import type {
  ChatRoomSnapshot,
  ChatSyncClientOptions,
  ChatSyncEvent,
  ChatSyncMetric,
  ChatSyncItem,
  ChatSyncMonitorSnapshot,
  ChatSyncMonitorUpdate,
  ChatSyncRangeResponse,
  ChatWatchResponse,
  SyncPriority,
  SyncTransportClient,
  WatchRoomOptions
} from "./types.js";

interface RoomState {
  roomId: string;
  basePriority: SyncPriority;
  effectivePriority: SyncPriority;
  hasFreshTailPriority: boolean;
  isActive: boolean;
  freshnessBudgetMs: number;
  knownLatestSeq: number;
  appliedLatestSeq: number;
  confirmedItems: Map<number, ChatSyncItem>;
  pendingItems: Map<string, ChatSyncItem>;
  consecutiveSyncFailures: number;
  syncBackoffUntil?: number;
  syncRetryTimer?: ReturnType<typeof setTimeout>;
  freshnessBudgetTimer?: ReturnType<typeof setTimeout>;
  enqueuedAt?: number;
  lastSyncedAt?: number;
  latestObservedAt?: number;
  currentBatchSize: number;
  activityTimeout?: ReturnType<typeof setTimeout>;
  outboundLoopMetrics: Map<
    string,
    {
      startedAt: number;
      pendingVisibleAt?: number;
      confirmedVisibleAt?: number;
    }
  >;
}

interface ApplyConfirmedItemOptions {
  recordLiveReceiveTiming?: boolean;
}

const DEFAULT_PRIORITY: SyncPriority = 1;
const DEFAULT_SYNC_BATCH_SIZE = 50;
const DEFAULT_INITIAL_SYNC_BACKOFF_MS = 100;
const DEFAULT_MAX_SYNC_BACKOFF_MS = 2_000;
const DEFAULT_MAX_CONCURRENT_SYNCS = 1;
const DEFAULT_ACTIVE_FRESHNESS_BUDGET_MS = 2_000;
const DEFAULT_BACKGROUND_FRESHNESS_BUDGET_MS = 15_000;
const DEFAULT_AGING_BOOST_MS = 2_000;
const DEFAULT_PRIORITY_BURST_LIMIT = 2;
const DEFAULT_ACTIVE_ROOM_IDLE_MS = 30_000;
const DEFAULT_EVENT_LISTENER = () => {};
const DEFAULT_METRIC_LISTENER = () => {};
const DEFAULT_LOGGER = () => {};
const DEFAULT_MONITOR_LISTENER = () => {};

/**
 * Experimental chat mirror-sync engine.
 *
 * `client-v2` keeps chat state as a local mirror: the server announces room
 * heads/tails, and this scheduler decides when and how aggressively to fetch
 * missing ranges. UI code should subscribe to snapshots instead of poking at
 * scheduler internals.
 */
export class ChatSyncClientV2 {
  private readonly rooms = new Map<string, RoomState>();
  private readonly roomListeners = new Set<(snapshot: ChatRoomSnapshot) => void>();
  private readonly syncBatchSize: number;
  private readonly initialSyncBackoffMs: number;
  private readonly maxSyncBackoffMs: number;
  private readonly maxConcurrentSyncs: number;
  private readonly activeFreshnessBudgetMs: number;
  private readonly backgroundFreshnessBudgetMs: number;
  private readonly agingBoostMs: number;
  private readonly priorityBurstLimit: number;
  private readonly activeRoomIdleMs: number;
  private readonly onSyncEventCallback: (event: ChatSyncEvent) => void;
  private readonly onSyncMetricCallback: (metric: ChatSyncMetric) => void;
  private readonly onMonitorUpdateCallback: (update: ChatSyncMonitorUpdate) => void;
  private readonly detailedLogging: boolean;
  private readonly logger: (entry: ClientDiagnosticLog) => void;
  private readonly queuedRoomsByPriority = new Map<SyncPriority, string[]>();
  private readonly monitorListeners = new Set<(update: ChatSyncMonitorUpdate) => void>();
  private processing = false;
  private activeSyncs = 0;
  private lastServedPriority?: SyncPriority;
  private currentPriorityBurst = 0;
  private readonly unsubscribeHook: () => void;
  private readonly unsubscribeControl?: () => void;

  constructor(
    private readonly transport: SyncTransportClient,
    options: ChatSyncClientOptions = {}
  ) {
    this.syncBatchSize = Math.max(1, options.syncBatchSize ?? DEFAULT_SYNC_BATCH_SIZE);
    this.initialSyncBackoffMs = Math.max(10, options.initialSyncBackoffMs ?? DEFAULT_INITIAL_SYNC_BACKOFF_MS);
    this.maxSyncBackoffMs = Math.max(this.initialSyncBackoffMs, options.maxSyncBackoffMs ?? DEFAULT_MAX_SYNC_BACKOFF_MS);
    this.maxConcurrentSyncs = Math.max(1, options.maxConcurrentSyncs ?? DEFAULT_MAX_CONCURRENT_SYNCS);
    this.activeFreshnessBudgetMs = Math.max(0, options.activeFreshnessBudgetMs ?? DEFAULT_ACTIVE_FRESHNESS_BUDGET_MS);
    this.backgroundFreshnessBudgetMs = Math.max(
      this.activeFreshnessBudgetMs,
      options.backgroundFreshnessBudgetMs ?? DEFAULT_BACKGROUND_FRESHNESS_BUDGET_MS
    );
    this.agingBoostMs = Math.max(100, options.agingBoostMs ?? DEFAULT_AGING_BOOST_MS);
    this.priorityBurstLimit = Math.max(1, options.priorityBurstLimit ?? DEFAULT_PRIORITY_BURST_LIMIT);
    this.activeRoomIdleMs = Math.max(250, options.activeRoomIdleMs ?? DEFAULT_ACTIVE_ROOM_IDLE_MS);
    this.onSyncEventCallback = options.onSyncEvent ?? DEFAULT_EVENT_LISTENER;
    this.onSyncMetricCallback = options.onSyncMetric ?? DEFAULT_METRIC_LISTENER;
    this.onMonitorUpdateCallback = options.onMonitorUpdate ?? DEFAULT_MONITOR_LISTENER;
    this.detailedLogging = options.detailedLogging ?? false;
    this.logger = options.logger ?? DEFAULT_LOGGER;
    this.unsubscribeHook = this.transport.onHook((hook) => {
      void this.handleHook(hook);
    });
    this.unsubscribeControl = this.transport.onControlMessage?.((message) => {
      void this.handleControlMessage(message);
    });
  }

  dispose(): void {
    this.unsubscribeHook();
    this.unsubscribeControl?.();
    for (const state of this.rooms.values()) {
      if (state.syncRetryTimer) {
        clearTimeout(state.syncRetryTimer);
        state.syncRetryTimer = undefined;
      }
      if (state.freshnessBudgetTimer) {
        clearTimeout(state.freshnessBudgetTimer);
        state.freshnessBudgetTimer = undefined;
      }
      if (state.activityTimeout) {
        clearTimeout(state.activityTimeout);
        state.activityTimeout = undefined;
      }
    }
    this.emitMonitorUpdate("lifecycle");
  }

  onRoomUpdated(listener: (snapshot: ChatRoomSnapshot) => void): () => void {
    this.roomListeners.add(listener);
    return () => {
      this.roomListeners.delete(listener);
    };
  }

  onMonitorUpdate(listener: (update: ChatSyncMonitorUpdate) => void): () => void {
    this.monitorListeners.add(listener);
    // Emit once on subscribe so React hooks can initialize state without an
    // extra imperative `getMonitorSnapshot()` call.
    listener({
      reason: "lifecycle",
      at: nowMs(),
      snapshot: this.getMonitorSnapshot()
    });
    return () => {
      this.monitorListeners.delete(listener);
    };
  }

  getRoomSnapshot(roomId: string): ChatRoomSnapshot | undefined {
    const state = this.rooms.get(roomId);
    return state ? this.toSnapshot(state) : undefined;
  }

  getMonitorSnapshot(): ChatSyncMonitorSnapshot {
    const queueDepth = [...this.queuedRoomsByPriority.values()].reduce((sum, queue) => sum + queue.length, 0);
    const rooms = [...this.rooms.values()]
      .map((state) => ({
        roomId: state.roomId,
        priority: state.basePriority,
        effectivePriority: state.effectivePriority,
        isActive: state.isActive,
        knownLatestSeq: state.knownLatestSeq,
        appliedLatestSeq: state.appliedLatestSeq,
        pendingCount: state.pendingItems.size,
        confirmedCount: state.confirmedItems.size,
        needsSync: state.knownLatestSeq > state.appliedLatestSeq,
        consecutiveSyncFailures: state.consecutiveSyncFailures,
        syncBackoffUntil: state.syncBackoffUntil,
        latestObservedAt: state.latestObservedAt,
        lastSyncedAt: state.lastSyncedAt
      }))
      .sort((left, right) => left.roomId.localeCompare(right.roomId));
    return {
      at: nowMs(),
      queueDepth,
      activeSyncs: this.activeSyncs,
      backgroundWaiting: rooms.filter((room) => !room.isActive && room.needsSync).length,
      watchedRooms: rooms.length,
      activeRooms: rooms.filter((room) => room.isActive).length,
      roomsNeedingSync: rooms.filter((room) => room.needsSync).length,
      pendingOutboundMessages: rooms.reduce((sum, room) => sum + room.pendingCount, 0),
      maxConcurrentSyncs: this.maxConcurrentSyncs,
      rooms
    };
  }

  async watchRoom(roomId: string, options: WatchRoomOptions = {}): Promise<ChatRoomSnapshot> {
    const priority = options.priority ?? DEFAULT_PRIORITY;
    const state = this.ensureRoom(roomId, priority);
    state.basePriority = priority;
    state.isActive = options.isActive ?? state.isActive;
    state.freshnessBudgetMs = options.freshnessBudgetMs ?? this.getFreshnessBudgetForActivity(state.isActive);
    if (!state.hasFreshTailPriority) {
      state.effectivePriority = priority;
    }

    const response = await this.transport.invoke<ChatWatchResponse>(
      "chat.watch",
      { roomId },
      { retryable: true }
    );
    state.knownLatestSeq = Math.max(state.knownLatestSeq, response.latestSeq);
    this.emitSyncEvent("room.watched", roomId, state.basePriority, {
      latestSeq: response.latestSeq
    });
    this.log("info", "room.watched", {
      latestSeq: response.latestSeq,
      priority,
      isActive: state.isActive
    }, roomId);
    this.emitRoomSnapshot(state);
    if (state.knownLatestSeq > state.appliedLatestSeq) {
      this.requestSync(state, "watch");
    }
    this.touchRoomActivity(state, state.isActive);
    this.emitMonitorUpdate("room-state", roomId);
    return this.toSnapshot(state);
  }

  setRoomActivity(roomId: string, isActive: boolean): void {
    const state = this.rooms.get(roomId);
    if (!state) {
      return;
    }
    state.isActive = isActive;
    state.freshnessBudgetMs = this.getFreshnessBudgetForActivity(isActive);
    this.emitSyncEvent("room.activity_changed", roomId, state.basePriority, {
      isActive
    });
    this.log("info", "room.activity_changed", {
      isActive,
      source: "manual"
    }, roomId);
    this.emitMetric("room.activity_active", isActive ? 1 : 0, {
      roomId,
      tags: { source: "manual" }
    });
    if (isActive && state.knownLatestSeq > state.appliedLatestSeq) {
      state.hasFreshTailPriority = true;
      state.effectivePriority = 0;
      this.requestSync(state, "activity");
    }
    this.touchRoomActivity(state, isActive);
    this.emitRoomSnapshot(state);
    this.emitMonitorUpdate("room-state", roomId);
  }

  async sendMessage(roomId: string, text: string): Promise<ChatSyncItem> {
    const state = this.ensureRoom(roomId, DEFAULT_PRIORITY);
    this.promoteRoomToActive(state, "send");
    const clientMessageId = createClientMessageId();
    const startedAt = nowMs();
    const pendingItem: ChatSyncItem = {
      id: `pending:${clientMessageId}`,
      type: "chat-message",
      roomId,
      serverSeq: 0,
      clientMessageId,
      authorId: "self",
      text,
      createdAt: nowMs(),
      sentAtMs: startedAt,
      state: "pending"
    };
    state.outboundLoopMetrics.set(clientMessageId, { startedAt });
    state.pendingItems.set(clientMessageId, pendingItem);
    this.emitSyncEvent("message.pending", roomId, state.basePriority, {
      clientMessageId
    });
    this.log("info", "message.pending", {
      clientMessageId
    }, roomId);
    this.emitRoomSnapshot(state);
    this.emitMonitorUpdate("room-state", roomId);
    this.captureOutboundVisibility(state, clientMessageId, "pending");

    const confirmed = await this.transport.invoke<ChatMessage>(
      "chat.send",
      { roomId, text, clientMessageId },
      { retryable: false }
    );
    const nextItem = this.applyConfirmedItem(state, confirmed);
    this.emitSyncEvent("message.confirmed", roomId, state.basePriority, {
      clientMessageId,
      serverSeq: confirmed.serverSeq
    });
    this.log("info", "message.confirmed", {
      clientMessageId,
      serverSeq: confirmed.serverSeq
    }, roomId);
    // Direct send confirmations can leap ahead of older missing items. When
    // that happens we immediately schedule a backfill sync so UI mirrors stop
    // showing sparse message lists with mid-sequence gaps.
    if (state.appliedLatestSeq < state.knownLatestSeq) {
      this.requestSync(state, "has-more");
    }
    this.emitRoomSnapshot(state);
    this.emitMonitorUpdate("room-state", roomId);
    this.captureOutboundVisibility(state, clientMessageId, "confirmed");
    return nextItem;
  }

  private async handleHook(hook: HookEvent): Promise<void> {
    if (hook.hook !== "chat.tail.updated") {
      return;
    }
    const data = isRecord(hook.data) ? hook.data : {};
    const roomId = typeof data.roomId === "string" ? data.roomId : hook.key;
    const latestSeq = typeof data.latestSeq === "number" ? data.latestSeq : undefined;
    if (!roomId || latestSeq === undefined) {
      return;
    }
    const state = this.rooms.get(roomId);
    if (!state) {
      return;
    }
    if (latestSeq <= state.knownLatestSeq) {
      return;
    }
    this.log("debug", "tail.hook.received", {
      latestSeq,
      previousKnownLatestSeq: state.knownLatestSeq
    }, roomId);
    state.knownLatestSeq = latestSeq;
    state.latestObservedAt = nowMs();
    state.hasFreshTailPriority = true;
    state.effectivePriority = 0;
    this.emitRoomSnapshot(state);
    this.emitMonitorUpdate("room-state", roomId);
    this.requestSync(state, "tail-hook");
  }

  private async handleControlMessage(message: {
    type: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    if (message.type !== "pong") {
      return;
    }
    const roomHeads = Array.isArray(message.payload.roomHeads) ? message.payload.roomHeads : [];
    for (const item of roomHeads) {
      if (!isRecord(item) || typeof item.roomId !== "string" || typeof item.latestSeq !== "number") {
        continue;
      }
      const state = this.rooms.get(item.roomId);
      if (!state) {
        continue;
      }
      if (item.latestSeq <= state.knownLatestSeq) {
        continue;
      }
      const previousKnownLatestSeq = state.knownLatestSeq;
      state.knownLatestSeq = item.latestSeq;
      state.latestObservedAt = nowMs();
      state.hasFreshTailPriority = true;
      state.effectivePriority = 0;
      this.emitSyncEvent("sync.head_hint_applied", item.roomId, state.basePriority, {
        latestSeq: item.latestSeq
      });
      this.log("debug", "sync.head_hint_applied", {
        latestSeq: item.latestSeq,
        previousKnownLatestSeq
      }, item.roomId);
      this.emitRoomSnapshot(state);
      this.emitMonitorUpdate("room-state", item.roomId);
      if (state.knownLatestSeq > state.appliedLatestSeq) {
        this.requestSync(state, "head-hint");
      }
    }
  }

  private ensureRoom(roomId: string, priority: SyncPriority): RoomState {
    const existing = this.rooms.get(roomId);
    if (existing) {
      return existing;
    }
    const created: RoomState = {
      roomId,
      basePriority: priority,
      effectivePriority: priority,
      hasFreshTailPriority: false,
      isActive: true,
      freshnessBudgetMs: this.activeFreshnessBudgetMs,
      knownLatestSeq: 0,
      appliedLatestSeq: 0,
      confirmedItems: new Map<number, ChatSyncItem>(),
      pendingItems: new Map<string, ChatSyncItem>(),
      outboundLoopMetrics: new Map(),
      consecutiveSyncFailures: 0,
      currentBatchSize: this.syncBatchSize
    };
    this.rooms.set(roomId, created);
    return created;
  }

  private enqueueSync(roomId: string, _priority: SyncPriority): void {
    const state = this.rooms.get(roomId);
    if (state?.syncBackoffUntil && state.syncBackoffUntil > nowMs()) {
      this.scheduleRetryAfterBackoff(state);
      return;
    }
    if (!state) {
      return;
    }
    const priority = state.effectivePriority;
    const queue = this.queuedRoomsByPriority.get(priority) ?? [];
    if (!queue.includes(roomId)) {
      queue.push(roomId);
      this.queuedRoomsByPriority.set(priority, queue);
      state.enqueuedAt = nowMs();
      this.emitSyncEvent("sync.enqueued", roomId, priority);
      this.log("debug", "sync.enqueued", {
        queuePriority: priority,
        queueDepth: queue.length
      }, roomId);
      this.emitSchedulerMetrics();
      this.emitMonitorUpdate("scheduler", roomId);
    }
    void this.processSyncQueue();
  }

  private async processSyncQueue(): Promise<void> {
    if (this.processing) {
      return;
    }
    this.processing = true;
    try {
      while (true) {
        let launched = false;
        while (this.activeSyncs < this.maxConcurrentSyncs) {
          const next = this.dequeueNextRoom();
          if (!next) {
            break;
          }
          const state = this.rooms.get(next.roomId);
          if (!state) {
            continue;
          }
          launched = true;
          this.activeSyncs += 1;
          this.emitSchedulerMetrics();
          this.emitMonitorUpdate("scheduler", state.roomId);
          void this.syncRoom(state).finally(() => {
            this.activeSyncs -= 1;
            this.emitSchedulerMetrics();
            this.emitMonitorUpdate("scheduler", state.roomId);
            void this.processSyncQueue();
          });
        }
        if (this.activeSyncs === 0 && !launched) {
          break;
        }
        if (this.activeSyncs > 0) {
          break;
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private dequeueNextRoom(): { roomId: string; priority: SyncPriority } | undefined {
    const candidates = this.collectQueueCandidates();
    if (candidates.length === 0) {
      return undefined;
    }

    candidates.sort((left, right) => {
      if (left.agedPriority !== right.agedPriority) {
        return left.agedPriority - right.agedPriority;
      }
      return left.enqueuedAt - right.enqueuedAt;
    });

    let selected = candidates[0];
    if (
      this.lastServedPriority !== undefined &&
      selected.agedPriority === this.lastServedPriority &&
      this.currentPriorityBurst >= this.priorityBurstLimit
    ) {
      const alternate = candidates.find((candidate) => candidate.agedPriority !== this.lastServedPriority);
      if (alternate) {
        selected = alternate;
      }
    }

    const queue = this.queuedRoomsByPriority.get(selected.queuePriority);
    if (!queue) {
      return undefined;
    }
    const index = queue.indexOf(selected.roomId);
    if (index >= 0) {
      queue.splice(index, 1);
    }
    if (queue.length === 0) {
      this.queuedRoomsByPriority.delete(selected.queuePriority);
    } else {
      this.queuedRoomsByPriority.set(selected.queuePriority, queue);
    }
    this.emitSchedulerMetrics();
    this.log("debug", "scheduler.selected_room", {
      agedPriority: selected.agedPriority,
      queuePriority: selected.queuePriority,
      currentPriorityBurst: this.currentPriorityBurst
    }, selected.roomId);

    if (this.lastServedPriority === selected.agedPriority) {
      this.currentPriorityBurst += 1;
    } else {
      this.lastServedPriority = selected.agedPriority;
      this.currentPriorityBurst = 1;
    }

    return { roomId: selected.roomId, priority: selected.agedPriority };
  }

  private async syncRoom(state: RoomState): Promise<void> {
    if (state.syncBackoffUntil && state.syncBackoffUntil > nowMs()) {
      this.scheduleRetryAfterBackoff(state);
      return;
    }
    const fromSeq = state.appliedLatestSeq + 1;
    if (fromSeq > state.knownLatestSeq) {
      return;
    }
    this.emitSyncEvent("sync.started", state.roomId, state.effectivePriority, {
      fromSeq,
      knownLatestSeq: state.knownLatestSeq
    });
    this.log("info", "sync.started", {
      fromSeq,
      knownLatestSeq: state.knownLatestSeq,
      batchSize: state.currentBatchSize
    }, state.roomId);

    try {
      const response = await this.transport.invoke<ChatSyncRangeResponse>(
        "chat.sync.range",
        {
          roomId: state.roomId,
          fromSeq,
          limit: state.currentBatchSize
        },
        { retryable: true }
      );
      state.knownLatestSeq = Math.max(state.knownLatestSeq, response.latestSeq);
      state.consecutiveSyncFailures = 0;
      state.syncBackoffUntil = undefined;
      state.lastSyncedAt = nowMs();
      state.currentBatchSize = Math.min(this.syncBatchSize, state.currentBatchSize + Math.max(1, Math.floor(this.syncBatchSize / 4)));
      const recordLiveReceiveTiming = state.latestObservedAt !== undefined;
      for (const item of response.items) {
        this.applyConfirmedItem(state, item, {
          recordLiveReceiveTiming
        });
      }
      if (state.appliedLatestSeq >= state.knownLatestSeq) {
        state.hasFreshTailPriority = false;
        state.effectivePriority = state.basePriority;
      }
      this.emitSyncEvent("sync.completed", state.roomId, state.effectivePriority, {
        fromSeq,
        delivered: response.items.length,
        latestSeq: response.latestSeq,
        hasMore: response.hasMore
      });
      this.log("info", "sync.completed", {
        fromSeq,
        delivered: response.items.length,
        latestSeq: response.latestSeq,
        hasMore: response.hasMore,
        appliedLatestSeq: state.appliedLatestSeq
      }, state.roomId);
      this.emitRoomSnapshot(state);
      this.emitMonitorUpdate("room-state", state.roomId);
      if (response.hasMore || state.appliedLatestSeq < state.knownLatestSeq) {
        this.requestSync(state, "has-more");
      }
    } catch (error) {
      const normalized = error instanceof SocketError ? error : SocketError.wrap(error, "REQUEST_TIMEOUT", {
        functionName: "syncRoom"
      });
      state.consecutiveSyncFailures += 1;
      state.currentBatchSize = Math.max(1, Math.floor(state.currentBatchSize / 2));
      const backoffMs = Math.min(
        this.maxSyncBackoffMs,
        this.initialSyncBackoffMs * 2 ** Math.max(0, state.consecutiveSyncFailures - 1)
      );
      state.syncBackoffUntil = nowMs() + backoffMs;
      this.emitSyncEvent("sync.failed", state.roomId, state.effectivePriority, {
        fromSeq,
        error: normalized.message
      });
      this.log("warn", "sync.failed", {
        fromSeq,
        error: normalized.message,
        consecutiveSyncFailures: state.consecutiveSyncFailures
      }, state.roomId);
      this.emitSyncEvent("sync.backoff_scheduled", state.roomId, state.effectivePriority, {
        fromSeq,
        backoffMs,
        currentBatchSize: state.currentBatchSize
      });
      this.log("warn", "sync.backoff_scheduled", {
        fromSeq,
        backoffMs,
        currentBatchSize: state.currentBatchSize
      }, state.roomId);
      this.emitMonitorUpdate("room-state", state.roomId);
      this.scheduleRetryAfterBackoff(state);
    }
  }

  private applyConfirmedItem(
    state: RoomState,
    item: ChatMessage,
    options: ApplyConfirmedItemOptions = {}
  ): ChatSyncItem {
    const pending = state.pendingItems.get(item.clientMessageId);
    state.pendingItems.delete(item.clientMessageId);
    let nextItem: ChatSyncItem;

    if (pending?.sentAtMs !== undefined) {
      const receivedAtMs = nowMs();
      const sentAtMs = pending.sentAtMs;
      nextItem = {
        ...item,
        sentAtMs,
        receivedAtMs,
        deliveryGapMs: Math.max(0, receivedAtMs - sentAtMs),
        state: "confirmed"
      };
    } else if (options.recordLiveReceiveTiming) {
      const receivedAtMs = nowMs();
      const sentAtMs = item.createdAt;
      nextItem = {
        ...item,
        sentAtMs,
        receivedAtMs,
        deliveryGapMs: Math.max(0, receivedAtMs - sentAtMs),
        state: "confirmed"
      };
    } else {
      nextItem = {
        ...item,
        state: "confirmed"
      };
    }

    state.confirmedItems.set(item.serverSeq, nextItem);
    while (state.confirmedItems.has(state.appliedLatestSeq + 1)) {
      state.appliedLatestSeq += 1;
    }
    state.knownLatestSeq = Math.max(state.knownLatestSeq, item.serverSeq);
    if (state.appliedLatestSeq >= state.knownLatestSeq) {
      state.hasFreshTailPriority = false;
      state.effectivePriority = state.basePriority;
    }
    return nextItem;
  }

  private scheduleRetryAfterBackoff(state: RoomState): void {
    if (!state.syncBackoffUntil) {
      return;
    }
    if (state.syncRetryTimer) {
      return;
    }
    const delayMs = Math.max(0, state.syncBackoffUntil - nowMs());
    this.log("debug", "sync.retry_waiting", {
      delayMs
    }, state.roomId);
    state.syncRetryTimer = setTimeout(() => {
      state.syncRetryTimer = undefined;
      state.syncBackoffUntil = undefined;
      this.enqueueSync(state.roomId, state.basePriority);
    }, delayMs);
  }

  private requestSync(state: RoomState, reason: "watch" | "activity" | "tail-hook" | "head-hint" | "has-more"): void {
    if (state.isActive || reason === "has-more" || reason === "activity") {
      this.enqueueSync(state.roomId, state.basePriority);
      return;
    }

    const observedAt = state.latestObservedAt ?? nowMs();
    const ageMs = nowMs() - observedAt;
    if (ageMs >= state.freshnessBudgetMs) {
      this.enqueueSync(state.roomId, state.basePriority);
      return;
    }

    if (state.freshnessBudgetTimer) {
      return;
    }
    // Background rooms are allowed to lag briefly. This is the core throttle
    // valve that keeps active conversations responsive under load.
    const delayMs = Math.max(0, state.freshnessBudgetMs - ageMs);
    this.log("debug", "sync.deferred_by_freshness_budget", {
      reason,
      ageMs,
      delayMs,
      freshnessBudgetMs: state.freshnessBudgetMs
    }, state.roomId);
    state.freshnessBudgetTimer = setTimeout(() => {
      state.freshnessBudgetTimer = undefined;
      if (state.knownLatestSeq > state.appliedLatestSeq) {
        this.enqueueSync(state.roomId, state.basePriority);
      }
    }, delayMs);
  }

  private getFreshnessBudgetForActivity(isActive: boolean): number {
    return isActive ? this.activeFreshnessBudgetMs : this.backgroundFreshnessBudgetMs;
  }

  private promoteRoomToActive(state: RoomState, source: "watch" | "send" | "auto"): void {
    if (!state.isActive) {
      state.isActive = true;
      state.freshnessBudgetMs = this.activeFreshnessBudgetMs;
      this.emitSyncEvent("room.activity_changed", state.roomId, state.basePriority, {
        isActive: true,
        source
      });
      this.log("info", "room.activity_changed", {
        isActive: true,
        source
      }, state.roomId);
      this.emitMetric("room.activity_active", 1, {
        roomId: state.roomId,
        tags: { source }
      });
      this.emitMonitorUpdate("room-state", state.roomId);
    }
    this.touchRoomActivity(state, true);
  }

  private touchRoomActivity(state: RoomState, keepActive: boolean): void {
    if (state.activityTimeout) {
      clearTimeout(state.activityTimeout);
      state.activityTimeout = undefined;
    }
    if (!keepActive) {
      return;
    }
    state.activityTimeout = setTimeout(() => {
      state.activityTimeout = undefined;
      if (!state.isActive) {
        return;
      }
      state.isActive = false;
      state.freshnessBudgetMs = this.backgroundFreshnessBudgetMs;
      this.emitSyncEvent("room.activity_changed", state.roomId, state.basePriority, {
        isActive: false,
        source: "idle"
      });
      this.log("info", "room.activity_changed", {
        isActive: false,
        source: "idle"
      }, state.roomId);
      this.emitMetric("room.activity_active", 0, {
        roomId: state.roomId,
        tags: { source: "idle" }
      });
      this.emitRoomSnapshot(state);
      this.emitMonitorUpdate("room-state", state.roomId);
    }, this.activeRoomIdleMs);
  }

  private emitSchedulerMetrics(): void {
    const queueDepth = [...this.queuedRoomsByPriority.values()].reduce((sum, queue) => sum + queue.length, 0);
    const backgroundWaiting = [...this.rooms.values()].filter(
      (state) => !state.isActive && state.knownLatestSeq > state.appliedLatestSeq
    ).length;
    this.emitMetric("scheduler.queue_depth", queueDepth);
    this.emitMetric("scheduler.active_syncs", this.activeSyncs);
    this.emitMetric("scheduler.background_waiting", backgroundWaiting);
    this.log("debug", "scheduler.metrics_emitted", {
      queueDepth,
      activeSyncs: this.activeSyncs,
      backgroundWaiting
    });
  }

  private collectQueueCandidates(): Array<{
    roomId: string;
    queuePriority: SyncPriority;
    agedPriority: SyncPriority;
    enqueuedAt: number;
  }> {
    const candidates: Array<{
      roomId: string;
      queuePriority: SyncPriority;
      agedPriority: SyncPriority;
      enqueuedAt: number;
    }> = [];

    for (const [queuePriority, roomIds] of this.queuedRoomsByPriority.entries()) {
      for (const roomId of roomIds) {
        const state = this.rooms.get(roomId);
        if (!state) {
          continue;
        }
        const enqueuedAt = state.enqueuedAt ?? nowMs();
        const waitMs = nowMs() - enqueuedAt;
        const agedPriority = Math.max(
          0,
          state.effectivePriority - Math.floor(waitMs / this.agingBoostMs)
        ) as SyncPriority;
        candidates.push({
          roomId,
          queuePriority,
          agedPriority,
          enqueuedAt
        });
      }
    }

    return candidates;
  }

  private toSnapshot(state: RoomState): ChatRoomSnapshot {
    const confirmedItems = [...state.confirmedItems.values()].sort((left, right) => left.serverSeq - right.serverSeq);
    const pendingItems = [...state.pendingItems.values()].sort((left, right) => left.createdAt - right.createdAt);
    return {
      roomId: state.roomId,
      priority: state.basePriority,
      knownLatestSeq: state.knownLatestSeq,
      appliedLatestSeq: state.appliedLatestSeq,
      holes: computeHoles(state),
      items: [...confirmedItems, ...pendingItems]
    };
  }

  private emitRoomSnapshot(state: RoomState): void {
    const snapshot = this.toSnapshot(state);
    for (const listener of this.roomListeners) {
      listener(snapshot);
    }
  }

  private captureOutboundVisibility(
    state: RoomState,
    clientMessageId: string,
    phase: "pending" | "confirmed"
  ): void {
    const tracker = state.outboundLoopMetrics.get(clientMessageId);
    if (!tracker) {
      return;
    }

    const visibleAt = nowMs();
    if (phase === "pending") {
      if (tracker.pendingVisibleAt !== undefined) {
        return;
      }
      tracker.pendingVisibleAt = visibleAt;
      const durationMs = visibleAt - tracker.startedAt;
      this.emitMetric("message.loop.pending_visible_ms", durationMs, {
        roomId: state.roomId,
        tags: { clientMessageId }
      });
      this.emitSyncEvent("message.visible", state.roomId, state.basePriority, {
        clientMessageId,
        phase,
        durationMs
      });
      this.log("info", "message.visible", {
        clientMessageId,
        phase,
        durationMs
      }, state.roomId);
      return;
    }

    if (tracker.confirmedVisibleAt !== undefined) {
      return;
    }
    tracker.confirmedVisibleAt = visibleAt;
    const durationMs = visibleAt - tracker.startedAt;
    this.emitMetric("message.loop.confirmed_visible_ms", durationMs, {
      roomId: state.roomId,
      tags: { clientMessageId }
    });
    this.emitSyncEvent("message.visible", state.roomId, state.basePriority, {
      clientMessageId,
      phase,
      durationMs
    });
    this.log("info", "message.visible", {
      clientMessageId,
      phase,
      durationMs
    }, state.roomId);
    state.outboundLoopMetrics.delete(clientMessageId);
  }

  private emitSyncEvent(
    type: ChatSyncEvent["type"],
    roomId: string,
    priority: SyncPriority,
    details?: Record<string, unknown>
  ): void {
    const event: ChatSyncEvent = {
      type,
      roomId,
      priority,
      details,
      at: nowMs()
    };
    this.onSyncEventCallback(event);
    this.emitMonitorUpdate("event", roomId, event);
  }

  private emitMetric(
    name: ChatSyncMetric["name"],
    value: number,
    fields: Omit<ChatSyncMetric, "name" | "value" | "at"> = {}
  ): void {
    const metric: ChatSyncMetric = {
      name,
      value,
      at: nowMs(),
      ...fields
    };
    this.onSyncMetricCallback(metric);
    this.emitMonitorUpdate("metric", fields.roomId, undefined, metric);
  }

  private emitMonitorUpdate(
    reason: ChatSyncMonitorUpdate["reason"],
    roomId?: string,
    event?: ChatSyncEvent,
    metric?: ChatSyncMetric
  ): void {
    const update: ChatSyncMonitorUpdate = {
      reason,
      at: nowMs(),
      roomId,
      event,
      metric,
      snapshot: this.getMonitorSnapshot()
    };
    this.onMonitorUpdateCallback(update);
    for (const listener of this.monitorListeners) {
      listener(update);
    }
  }

  private log(
    level: ClientDiagnosticLog["level"],
    event: string,
    details?: Record<string, unknown>,
    roomId?: string
  ): void {
    if (!this.detailedLogging && level === "debug") {
      return;
    }
    this.logger({
      source: "client-v2-sync-engine",
      level,
      event,
      at: nowMs(),
      roomId,
      details
    });
  }
}

function computeHoles(state: RoomState): number[] {
  const holes: number[] = [];
  for (let seq = state.appliedLatestSeq + 1; seq <= state.knownLatestSeq; seq += 1) {
    if (!state.confirmedItems.has(seq)) {
      holes.push(seq);
    }
  }
  return holes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function createClientMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return createRequestId();
}
