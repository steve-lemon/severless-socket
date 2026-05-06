import type { Profile } from "../domain/profile.js";

export interface SessionReferenceStore {
  getSessionId(): Promise<string | undefined>;
  setSessionId(sessionId: string): Promise<void>;
  clearSessionId(): Promise<void>;
}

export interface HookEvent<TData = unknown> {
  hook: string;
  key: string;
  data: TData;
}

export interface ControlMessage {
  type: string;
  sessionId?: string;
  requestId?: string;
  messageId?: string;
  payload: Record<string, unknown>;
}

export type ClientLogLevel = "debug" | "info" | "warn" | "error";

export interface ClientDiagnosticLog {
  source: "client-v1-session-layer" | "client-v2-sync-engine";
  level: ClientLogLevel;
  event: string;
  at: number;
  connectionId?: string;
  sessionId?: string;
  requestId?: string;
  roomId?: string;
  details?: Record<string, unknown>;
}

export interface InvokeOptions {
  retryable?: boolean;
  recoveryTimeoutMs?: number;
}

export interface ChunkUploadOptions {
  transferId?: string;
  fieldPath: string;
  contentType: string;
  data: string;
  chunkBytes?: number;
  parallel?: boolean;
}

export interface ForceDisconnectOptions {
  code?: number;
  reason?: string;
}

export interface SessionMonitorEvent {
  type:
    | "connect.started"
    | "connect.succeeded"
    | "connect.failed"
    | "handshake.started"
    | "handshake.succeeded"
    | "handshake.failed"
    | "connection.closed"
    | "request.started"
    | "request.succeeded"
    | "request.failed"
    | "request.retrying"
    | "heartbeat.sent"
    | "heartbeat.timeout"
    | "message.duplicate_ignored"
    | "chunk.upload.started"
    | "chunk.upload.progress"
    | "chunk.upload.completed"
    | "chunk.upload.failed";
  at: number;
  connectionId?: string;
  sessionId?: string;
  requestId?: string;
  action?: string;
  details?: Record<string, unknown>;
}

export interface SessionMetric {
  name:
    | "connect.latency_ms"
    | "handshake.latency_ms"
    | "request.duration_ms"
    | "request.retry_count"
    | "heartbeat.timeout_count"
    | "duplicate_message_count"
    | "chunk.upload.duration_ms"
    | "chunk.upload.chunk_count"
    | "chunk.upload.bytes";
  value: number;
  at: number;
  connectionId?: string;
  sessionId?: string;
  requestId?: string;
  action?: string;
  tags?: Record<string, string>;
}

export interface SessionLayerOptions {
  url: string;
  authToken: string;
  clientKind?: "browser" | "node" | "unknown";
  connectTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
  recoveryTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  maxRecentMessageIds?: number;
  reconnect?: boolean;
  sessionStore?: SessionReferenceStore;
  webSocketFactory?: (url: string) => WebSocketLike;
  detailedLogging?: boolean;
  logger?: (entry: ClientDiagnosticLog) => void;
  onEvent?: (event: SessionMonitorEvent) => void;
  onMetric?: (metric: SessionMetric) => void;
}

export interface WebSocketLike {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string | ArrayBuffer | Uint8Array }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: Event | Error) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SessionSnapshot {
  connectionId?: string;
  sessionId?: string;
  connected: boolean;
  reconnecting?: boolean;
  lastActivityAt?: number;
}

export interface ProfileService {
  getProfile(id: string): Promise<Profile>;
  setProfile(id: string, updates?: Partial<Profile>): Promise<Profile>;
  onHook(listener: (hook: HookEvent<Profile>) => void): () => void;
}
