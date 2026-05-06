export type ClientKind = "browser" | "node" | "unknown";
export type DeliveryMode = "fire-and-forget" | "ack-required" | "request-response";
export type ConnectionRole = "primary" | "standby" | "unknown";

export interface Envelope<TPayload = unknown> {
  type: string;
  sessionId?: string;
  messageId?: string;
  requestId?: string;
  channel?: string;
  timestamp?: number;
  payload: TPayload;
  meta?: Record<string, unknown>;
}

export interface SessionState {
  sessionId: string;
  userId: string;
  client: ClientKind;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
  subscriptions: Set<string>;
  authToken?: string;
}

export interface ConnectionState {
  connectionId: string;
  sessionId?: string;
  connectedAt: number;
  lastActivityAt: number;
  role: ConnectionRole;
}

export interface TransferChunk {
  transferId: string;
  chunkIndex: number;
  totalChunks: number;
  totalSize: number;
  data: string;
  checksum?: string;
  fieldPath?: string;
  contentType?: string;
}

export interface TransferState {
  transferId: string;
  sessionId: string;
  type: string;
  totalChunks: number;
  totalSize: number;
  receivedChunks: Map<number, string>;
  createdAt: number;
  fieldPath?: string;
  contentType?: string;
  filePaths?: string[];
}

export interface ServerConfig {
  port: number;
  host: string;
  path: string;
  idleTimeoutMs: number;
  sessionLifetimeMs: number;
  heartbeatAckDelayMs: number;
  cleanupIntervalMs: number;
  maxPacketBytes: number;
  chunkPayloadBytes: number;
}

export interface ComparableLogEvent {
  schema: "serverless-socket-log/v1";
  source: string;
  phase: "lifecycle" | "inbound" | "outbound" | "decision" | "error";
  event: string;
  at: string;
  connectionId?: string;
  sessionId?: string;
  requestId?: string;
  messageId?: string;
  traceId?: string;
  details?: Record<string, unknown>;
}

export interface AuthResult {
  accepted: boolean;
  userId?: string;
  reasonCode?: string;
  retryable?: boolean;
}

export interface AuthContext {
  token?: string;
  sessionId?: string;
}

export interface Authenticator {
  authenticate(context: AuthContext): AuthResult;
}

export interface SocketAdapter {
  readonly id: string;
  readonly remoteAddress?: string;
  readonly isOpen: boolean;
  send(payload: string): void;
  close(code: number, reason: string): void;
}

export interface MockFaultClosePlan {
  code?: number;
  reason?: string;
}

export interface MockFaultProfile {
  outboundDelayMs?: number;
  dropNextPongCount?: number;
  dropNextTailHookCount?: number;
  closeOnNextRequest?: MockFaultClosePlan;
}

export interface MockFaultSnapshot {
  connectionId: string;
  outboundDelayMs: number;
  dropNextPongCount: number;
  dropNextTailHookCount: number;
  closeOnNextRequest?: MockFaultClosePlan;
}
