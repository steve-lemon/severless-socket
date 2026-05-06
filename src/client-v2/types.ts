import type { ChatItemState, ChatMessage } from "../domain/chat.js";
import type { ClientDiagnosticLog, ControlMessage, HookEvent, InvokeOptions } from "../client-v1/types.js";

export type SyncPriority = 0 | 1 | 2 | 3 | 4;

export interface SyncTransportClient {
  invoke<TResponse>(action: string, payload: Record<string, unknown>, options?: InvokeOptions): Promise<TResponse>;
  onHook(listener: (hook: HookEvent) => void): () => void;
  onControlMessage?(listener: (message: ControlMessage) => void): () => void;
}

export interface ChatSyncItem extends ChatMessage {
  state: ChatItemState;
  sentAtMs?: number;
  receivedAtMs?: number;
  deliveryGapMs?: number;
}

export interface ChatRoomSnapshot {
  roomId: string;
  priority: SyncPriority;
  knownLatestSeq: number;
  appliedLatestSeq: number;
  holes: number[];
  items: ChatSyncItem[];
}

export interface WatchRoomOptions {
  priority?: SyncPriority;
  isActive?: boolean;
  freshnessBudgetMs?: number;
}

export interface ChatSyncEvent {
  type:
    | "room.watched"
    | "room.activity_changed"
    | "sync.enqueued"
    | "sync.started"
    | "sync.completed"
    | "sync.failed"
    | "sync.backoff_scheduled"
    | "sync.head_hint_applied"
    | "message.pending"
    | "message.visible"
    | "message.confirmed";
  at: number;
  roomId: string;
  priority?: SyncPriority;
  details?: Record<string, unknown>;
}

export interface ChatSyncMetric {
  name:
    | "scheduler.queue_depth"
    | "scheduler.active_syncs"
    | "scheduler.background_waiting"
    | "room.activity_active"
    | "message.loop.pending_visible_ms"
    | "message.loop.confirmed_visible_ms";
  value: number;
  at: number;
  roomId?: string;
  tags?: Record<string, string>;
}

export interface ChatSyncRoomMonitor {
  roomId: string;
  priority: SyncPriority;
  effectivePriority: SyncPriority;
  isActive: boolean;
  knownLatestSeq: number;
  appliedLatestSeq: number;
  pendingCount: number;
  confirmedCount: number;
  needsSync: boolean;
  consecutiveSyncFailures: number;
  syncBackoffUntil?: number;
  latestObservedAt?: number;
  lastSyncedAt?: number;
}

export interface ChatSyncMonitorSnapshot {
  at: number;
  queueDepth: number;
  activeSyncs: number;
  backgroundWaiting: number;
  watchedRooms: number;
  activeRooms: number;
  roomsNeedingSync: number;
  pendingOutboundMessages: number;
  maxConcurrentSyncs: number;
  rooms: ChatSyncRoomMonitor[];
}

export interface ChatSyncMonitorUpdate {
  reason:
    | "room-state"
    | "scheduler"
    | "metric"
    | "event"
    | "lifecycle";
  at: number;
  roomId?: string;
  event?: ChatSyncEvent;
  metric?: ChatSyncMetric;
  snapshot: ChatSyncMonitorSnapshot;
}

export interface ChatSyncClientOptions {
  syncBatchSize?: number;
  initialSyncBackoffMs?: number;
  maxSyncBackoffMs?: number;
  maxConcurrentSyncs?: number;
  activeFreshnessBudgetMs?: number;
  backgroundFreshnessBudgetMs?: number;
  agingBoostMs?: number;
  priorityBurstLimit?: number;
  activeRoomIdleMs?: number;
  detailedLogging?: boolean;
  logger?: (entry: ClientDiagnosticLog) => void;
  onSyncEvent?: (event: ChatSyncEvent) => void;
  onSyncMetric?: (metric: ChatSyncMetric) => void;
  onMonitorUpdate?: (update: ChatSyncMonitorUpdate) => void;
}

export interface ChatWatchResponse {
  roomId: string;
  latestSeq: number;
  watched: boolean;
}

export interface ChatSyncRangeResponse {
  roomId: string;
  items: ChatMessage[];
  latestSeq: number;
  hasMore: boolean;
  nextFromSeq: number;
}
