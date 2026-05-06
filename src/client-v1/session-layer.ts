import { SocketError } from "../core/errors.js";
import { nowMs, syncServerTime } from "../core/time.js";
import type { Envelope } from "../core/types.js";
import { createDefaultWebSocketFactory, createRequestId, decodeSocketData } from "./runtime.js";
import type {
  ClientDiagnosticLog,
  ChunkUploadOptions,
  ForceDisconnectOptions,
  HookEvent,
  InvokeOptions,
  SessionMetric,
  SessionMonitorEvent,
  SessionLayerOptions,
  SessionReferenceStore,
  SessionSnapshot,
  WebSocketLike
} from "./types.js";

class MemorySessionReferenceStore implements SessionReferenceStore {
  private sessionId?: string;

  async getSessionId(): Promise<string | undefined> {
    return this.sessionId;
  }

  async setSessionId(sessionId: string): Promise<void> {
    this.sessionId = sessionId;
  }

  async clearSessionId(): Promise<void> {
    this.sessionId = undefined;
  }
}

interface PendingRequest {
  readonly requestId: string;
  readonly action: string;
  readonly startedAt: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface PendingHandshake {
  resolve: () => void;
  reject: (error: Error) => void;
}

interface PendingAck {
  resolve: (payload: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface PendingChunkedResponse {
  requestId?: string;
  fieldPath: string;
  originalType: string;
  chunks: Map<number, string>;
  totalChunks: number;
  basePayload?: Record<string, unknown>;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const DEFAULT_RECOVERY_TIMEOUT_MS = 10_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 90_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RECENT_MESSAGE_IDS = 1_000;
const DEFAULT_EVENT_LISTENER = () => {};
const DEFAULT_METRIC_LISTENER = () => {};
const DEFAULT_LOGGER = () => {};

/**
 * Stable connection/session layer used by the package root and `client-v1`.
 *
 * This class intentionally owns transport concerns only: WebSocket lifecycle,
 * session init/resume, heartbeat, request correlation, chunk ack handling,
 * duplicate message suppression, and operational callbacks. Domain APIs should
 * wrap `invoke()` rather than duplicating these rules.
 */
export class SessionClientLayer {
  private readonly connectTimeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly recoveryTimeoutMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly maxRecentMessageIds: number;
  private readonly sessionStore: SessionReferenceStore;
  private readonly webSocketFactory: (url: string) => WebSocketLike;
  private readonly onEventCallback: (event: SessionMonitorEvent) => void;
  private readonly onMetricCallback: (metric: SessionMetric) => void;
  private readonly detailedLogging: boolean;
  private readonly logger: (entry: ClientDiagnosticLog) => void;
  private readonly hookListeners = new Set<(hook: HookEvent) => void>();
  private readonly controlListeners = new Set<
    (message: {
      type: string;
      sessionId?: string;
      requestId?: string;
      messageId?: string;
      payload: Record<string, unknown>;
    }) => void
  >();
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly pendingAcks = new Map<string, PendingAck>();
  private readonly pendingChunkedResponses = new Map<string, PendingChunkedResponse>();
  private readonly reconnectEnabled: boolean;
  private readonly recentMessageIds = new Set<string>();
  private readonly recentMessageOrder: string[] = [];

  private socket?: WebSocketLike;
  private snapshot: SessionSnapshot = { connected: false, reconnecting: false };
  private intentionalClose = false;
  private connectPromise?: Promise<void>;
  private pendingHandshake?: PendingHandshake;
  private connectTimeout?: ReturnType<typeof setTimeout>;
  private handshakeTimeout?: ReturnType<typeof setTimeout>;
  private heartbeatInterval?: ReturnType<typeof setInterval>;
  private pongTimeout?: ReturnType<typeof setTimeout>;
  private connectStartedAt?: number;
  private handshakeStartedAt?: number;
  private duplicateMessageCount = 0;
  private heartbeatTimeoutCount = 0;
  private requestRetryCount = 0;

  constructor(private readonly options: SessionLayerOptions) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.recoveryTimeoutMs = options.recoveryTimeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.maxRecentMessageIds = Math.max(10, options.maxRecentMessageIds ?? DEFAULT_MAX_RECENT_MESSAGE_IDS);
    this.sessionStore = options.sessionStore ?? new MemorySessionReferenceStore();
    this.reconnectEnabled = options.reconnect ?? true;
    this.webSocketFactory = options.webSocketFactory ?? createDefaultWebSocketFactory();
    this.onEventCallback = options.onEvent ?? DEFAULT_EVENT_LISTENER;
    this.onMetricCallback = options.onMetric ?? DEFAULT_METRIC_LISTENER;
    this.detailedLogging = options.detailedLogging ?? false;
    this.logger = options.logger ?? DEFAULT_LOGGER;
  }

  async connect(): Promise<void> {
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.intentionalClose = false;
    this.connectStartedAt = nowMs();
    this.snapshot = {
      ...this.snapshot,
      reconnecting: false
    };
    this.emitEvent("connect.started");
    this.log("info", "connect.started", {
      url: this.options.url,
      reconnectEnabled: this.reconnectEnabled
    });

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const socket = this.webSocketFactory(this.options.url);
      this.socket = socket;
      this.pendingHandshake = { resolve, reject };
      this.armConnectTimeout(socket, reject);

      socket.onopen = async () => {
        this.clearConnectTimeout();
        this.handshakeStartedAt = nowMs();
        this.emitEvent("handshake.started");
        this.log("info", "handshake.started", {
          reusedSession: Boolean(await this.sessionStore.getSessionId())
        });
        this.armHandshakeTimeout(socket, reject);
        try {
          const existingSessionId = await this.sessionStore.getSessionId();
          // A reconnect never reuses a closed socket. It creates a new socket
          // and asks the server to resume the logical session instead.
          const envelope: Envelope = existingSessionId
            ? {
                type: "session.resume",
                sessionId: existingSessionId,
                messageId: createRequestId(),
                timestamp: nowMs(),
                payload: {
                  client: this.options.clientKind ?? "node",
                  authToken: this.options.authToken
                }
              }
            : {
                type: "session.init",
                messageId: createRequestId(),
                timestamp: nowMs(),
                payload: {
                  client: this.options.clientKind ?? "node",
                  authToken: this.options.authToken
                }
              };
          this.log("debug", "handshake.sent", {
            messageType: envelope.type,
            sessionId: existingSessionId
          });
          socket.send(JSON.stringify(envelope));
        } catch (error) {
          this.clearHandshakeTimeout();
          this.emitEvent("connect.failed", {
            details: { phase: "prepare", error: toError(error).message }
          });
          this.log("error", "connect.failed", {
            phase: "prepare",
            error: toError(error).message
          });
          reject(
            SocketError.wrap(error, "HANDSHAKE_PREPARE_FAILED", {
              functionName: "connect"
            })
          );
          this.connectPromise = undefined;
        }
      };

      socket.onmessage = (event) => {
        void this.handleMessage(event.data);
      };

      socket.onclose = () => {
        this.handleSocketClosed();
      };

      socket.onerror = (event) => {
        this.clearConnectTimeout();
        this.emitEvent("connect.failed", {
          details: { phase: "socket", error: toError(event).message }
        });
        this.log("error", "connect.failed", {
          phase: "socket",
          error: toError(event).message
        });
        reject(
          SocketError.wrap(event, "WEBSOCKET_ERROR", {
            functionName: "connect"
          })
        );
        this.connectPromise = undefined;
      };
    });

    return this.connectPromise;
  }

  async disconnect(): Promise<void> {
    this.intentionalClose = true;
    this.connectPromise = undefined;
    this.pendingHandshake = undefined;
    this.clearConnectionTimers();
    if (this.socket) {
      this.socket.close(1000, "client_disconnect");
      this.socket = undefined;
    }
    this.snapshot = {
      ...this.snapshot,
      connectionId: undefined,
      connected: false,
      reconnecting: false
    };
    this.log("info", "disconnect.completed");
    this.rejectPendingRequests(
      new SocketError("CLIENT_DISCONNECTED", {
        functionName: "disconnect"
      })
    );
    this.rejectPendingAcks(
      new SocketError("CLIENT_DISCONNECTED", {
        functionName: "disconnect"
      })
    );
  }

  async invoke<TResponse>(
    action: string,
    payload: Record<string, unknown>,
    options: InvokeOptions = {}
  ): Promise<TResponse> {
    const retryable = options.retryable ?? false;
    const recoveryDeadline = nowMs() + (options.recoveryTimeoutMs ?? this.recoveryTimeoutMs);

    while (true) {
      try {
        return await this.invokeOnce<TResponse>(action, payload);
      } catch (error) {
        const normalized = toError(error);

        // Retryable calls use a bounded recovery window so callers receive a
        // deterministic final error instead of waiting behind a broken socket.
        if (!retryable || !isRecoverableInvokeError(normalized) || nowMs() >= recoveryDeadline) {
          throw this.finalizeInvokeError(action, normalized, recoveryDeadline);
        }

        this.prepareRecoveryReconnect(normalized);
      }
    }
  }

  onHook(listener: (hook: HookEvent) => void): () => void {
    this.hookListeners.add(listener);
    return () => {
      this.hookListeners.delete(listener);
    };
  }

  onControlMessage(
    listener: (message: {
      type: string;
      sessionId?: string;
      requestId?: string;
      messageId?: string;
      payload: Record<string, unknown>;
    }) => void
  ): () => void {
    this.controlListeners.add(listener);
    return () => {
      this.controlListeners.delete(listener);
    };
  }

  getSnapshot(): SessionSnapshot {
    return { ...this.snapshot };
  }

  /**
   * Low-level fault-injection utility for demos and tests.
   *
   * Unlike `disconnect()`, this closes only the current transport so the normal
   * reconnect path can create a fresh one-time connection automatically.
   */
  forceCloseConnection(options: ForceDisconnectOptions = {}): boolean {
    const socket = this.socket;
    if (!socket) {
      return false;
    }

    this.intentionalClose = false;
    const code = options.code ?? 4012;
    const reason = options.reason ?? "forced_connection_close";
    this.log("warn", "connection.force_closed", {
      code,
      reason
    });
    socket.close(code, reason);
    return true;
  }

  async uploadChunkedData(options: ChunkUploadOptions): Promise<{
    transferId: string;
    totalChunks: number;
    totalSize: number;
  }> {
    await this.connect();
    const socket = this.socket;
    if (!socket || !this.snapshot.sessionId) {
      throw new SocketError("SOCKET_NOT_CONNECTED", {
        functionName: "uploadChunkedData"
      });
    }

    const transferId = options.transferId ?? createRequestId();
    const chunkBytes = Math.max(256, options.chunkBytes ?? 1024);
    const chunks = splitTextByBytes(options.data, chunkBytes);
    const totalSize = getUtf8ByteLength(options.data);
    const uploadStartedAt = nowMs();
    let uploadedChunks = 0;
    this.emitEvent("chunk.upload.started", {
      details: { transferId, totalChunks: chunks.length, totalSize, parallel: options.parallel ?? true }
    });
    this.log("info", "chunk.upload.started", {
      transferId,
      fieldPath: options.fieldPath,
      totalChunks: chunks.length,
      totalSize,
      parallel: options.parallel ?? true
    });
    this.emitMetric("chunk.upload.chunk_count", chunks.length, {
      tags: { fieldPath: options.fieldPath }
    });
    this.emitMetric("chunk.upload.bytes", totalSize, {
      tags: { fieldPath: options.fieldPath }
    });

    const uploadChunk = async (chunk: string, chunkIndex: number): Promise<void> => {
      const requestId = createRequestId();
      const envelope: Envelope = {
        type: "chunk.send",
        sessionId: this.snapshot.sessionId,
        messageId: createRequestId(),
        requestId,
        timestamp: nowMs(),
        payload: {
          transferId,
          chunkIndex,
          totalChunks: chunks.length,
          totalSize,
          fieldPath: options.fieldPath,
          contentType: options.contentType,
          data: chunk
        }
      };
      await this.sendAckEnvelope(requestId, envelope);
      uploadedChunks += 1;
      this.emitEvent("chunk.upload.progress", {
        requestId,
        details: { transferId, chunkIndex, uploadedChunks, totalChunks: chunks.length }
      });
      this.log("debug", "chunk.upload.progress", {
        transferId,
        chunkIndex,
        uploadedChunks,
        totalChunks: chunks.length
      }, requestId);
    };

    try {
      if (options.parallel ?? true) {
        await Promise.all(chunks.map((chunk, chunkIndex) => uploadChunk(chunk, chunkIndex)));
      } else {
        for (const [chunkIndex, chunk] of chunks.entries()) {
          await uploadChunk(chunk, chunkIndex);
        }
      }
    } catch (error) {
      this.emitEvent("chunk.upload.failed", {
        details: { transferId, uploadedChunks, totalChunks: chunks.length, error: toError(error).message }
      });
      this.log("error", "chunk.upload.failed", {
        transferId,
        uploadedChunks,
        totalChunks: chunks.length,
        error: toError(error).message
      });
      throw error;
    }

    this.emitEvent("chunk.upload.completed", {
      details: { transferId, totalChunks: chunks.length, totalSize }
    });
    this.log("info", "chunk.upload.completed", {
      transferId,
      totalChunks: chunks.length,
      totalSize
    });
    this.emitMetric("chunk.upload.duration_ms", nowMs() - uploadStartedAt, {
      tags: { fieldPath: options.fieldPath }
    });

    return {
      transferId,
      totalChunks: chunks.length,
      totalSize
    };
  }

  private async handleMessage(raw: string | ArrayBuffer | Uint8Array): Promise<void> {
    this.markInboundActivity();

    let envelope: Envelope<Record<string, unknown>>;
    try {
      const text = decodeSocketData(raw);
      envelope = JSON.parse(text) as Envelope<Record<string, unknown>>;
    } catch {
      return;
    }

    syncEnvelopeTime(envelope.payload);
    if (this.isDuplicateEnvelope(envelope)) {
      return;
    }

    if (envelope.type === "server.ready") {
      this.emitControlMessage(envelope);
      this.snapshot = {
        ...this.snapshot,
        connected: true,
        reconnecting: false,
        connectionId: typeof envelope.payload.connectionId === "string" ? envelope.payload.connectionId : undefined,
        lastActivityAt: nowMs()
      };
      if (this.connectStartedAt !== undefined) {
        this.emitMetric("connect.latency_ms", nowMs() - this.connectStartedAt);
      }
      this.emitEvent("connect.succeeded");
      this.log("info", "connect.succeeded", {
        connectionId: this.snapshot.connectionId
      });
      return;
    }

    if (envelope.type === "session.created" || envelope.type === "session.resumed") {
      this.emitControlMessage(envelope);
      const sessionId = typeof envelope.sessionId === "string" ? envelope.sessionId : undefined;
      if (sessionId) {
        await this.sessionStore.setSessionId(sessionId);
      }
      this.snapshot = {
        ...this.snapshot,
        sessionId,
        connected: true,
        reconnecting: false,
        lastActivityAt: nowMs()
      };
      this.clearHandshakeTimeout();
      this.startHeartbeat();
      if (this.handshakeStartedAt !== undefined) {
        this.emitMetric("handshake.latency_ms", nowMs() - this.handshakeStartedAt);
      }
      this.emitEvent("handshake.succeeded");
      this.log("info", "handshake.completed", {
        sessionId,
        resumed: envelope.type === "session.resumed"
      });
      if (this.pendingHandshake) {
        this.pendingHandshake.resolve();
        this.pendingHandshake = undefined;
      }
      return;
    }

    if (envelope.type === "session.resume_rejected") {
      this.emitControlMessage(envelope);
      await this.sessionStore.clearSessionId();
      this.clearHandshakeTimeout();
      if (this.pendingHandshake) {
        this.emitEvent("handshake.failed", {
          details: { phase: "resume_rejected" }
        });
        this.log("warn", "handshake.resume_rejected", {
          phase: "resume_rejected"
        });
        this.pendingHandshake.reject(
          new SocketError("SESSION_EXPIRED", {
            functionName: "handleMessage",
            message: "Session resume was rejected by the server."
          })
        );
        this.pendingHandshake = undefined;
      }
      this.socket?.close(4003, "session_resume_rejected");
      return;
    }

    if (envelope.type === "pong") {
      this.emitControlMessage(envelope);
      this.log("debug", "heartbeat.pong");
      return;
    }

    if (envelope.type === "response" && envelope.requestId) {
      const pending = this.pendingRequests.get(envelope.requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pendingRequests.delete(envelope.requestId);
        this.emitMetric("request.duration_ms", nowMs() - pending.startedAt, {
          requestId: envelope.requestId,
          action: pending.action
        });
        this.emitEvent("request.succeeded", {
          requestId: envelope.requestId,
          action: pending.action
        });
        this.log("info", "request.succeeded", {
          action: pending.action,
          durationMs: nowMs() - pending.startedAt
        }, envelope.requestId);
        pending.resolve(envelope.payload.data);
      }
      return;
    }

    if (envelope.type === "response.chunk") {
      this.acceptChunkedResponse(envelope);
      return;
    }

    if (envelope.type === "response.complete") {
      this.completeChunkedResponse(envelope);
      return;
    }

    if (envelope.type === "chunk.ack" && envelope.requestId) {
      const pendingAck = this.pendingAcks.get(envelope.requestId);
      if (pendingAck) {
        clearTimeout(pendingAck.timeout);
        this.pendingAcks.delete(envelope.requestId);
        this.log("debug", "chunk.upload.acknowledged", {}, envelope.requestId);
        pendingAck.resolve(envelope.payload);
      }
      return;
    }

    if (envelope.type === "error" && envelope.requestId) {
      const pendingAck = this.pendingAcks.get(envelope.requestId);
      if (pendingAck) {
        clearTimeout(pendingAck.timeout);
        this.pendingAcks.delete(envelope.requestId);
        const error = SocketError.fromPayload(envelope.payload, "handleMessage");
        this.log("error", "chunk.upload.failed", {
          error: error.message
        }, envelope.requestId);
        pendingAck.reject(error);
        return;
      }
      const pending = this.pendingRequests.get(envelope.requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pendingRequests.delete(envelope.requestId);
        const error = SocketError.fromPayload(envelope.payload, "handleMessage");
        this.log("error", "request.failed", {
          action: pending.action,
          error: error.message
        }, envelope.requestId);
        pending.reject(error);
      }
      return;
    }

    if (envelope.type === "auth.rejected") {
      this.emitControlMessage(envelope);
      await this.sessionStore.clearSessionId();
      const error = SocketError.fromPayload(envelope.payload, "handleMessage");
      this.clearHandshakeTimeout();
      this.emitEvent("handshake.failed", {
        details: { phase: "auth", error: error.message }
      });
      this.log("error", "handshake.failed", {
        phase: "auth",
        error: error.message
      });
      if (this.pendingHandshake) {
        this.pendingHandshake.reject(error);
        this.pendingHandshake = undefined;
      }
      this.rejectPendingRequests(error);
      this.rejectPendingAcks(error);
      return;
    }

    if (envelope.type === "business.hook") {
      const hook = envelope.payload as unknown as HookEvent;
      this.log("debug", "hook.received", {
        hook: hook.hook,
        key: hook.key
      });
      for (const listener of this.hookListeners) {
        listener(hook);
      }
    }
  }

  private emitControlMessage(envelope: Envelope<Record<string, unknown>>): void {
    for (const listener of this.controlListeners) {
      listener({
        type: envelope.type,
        sessionId: envelope.sessionId,
        requestId: envelope.requestId,
        messageId: envelope.messageId,
        payload: envelope.payload
      });
    }
  }

  private handleSocketClosed(): void {
    const shouldReconnect = !this.intentionalClose && this.reconnectEnabled;
    this.clearConnectionTimers();
    this.snapshot = {
      ...this.snapshot,
      connectionId: undefined,
      connected: false,
      reconnecting: shouldReconnect
    };
    if (this.pendingHandshake) {
      this.emitEvent("handshake.failed", {
        details: { phase: "close", reason: "Connection closed before session handshake completed." }
      });
      this.pendingHandshake.reject(
        new SocketError("CONNECTION_CLOSED", {
          functionName: "connect",
          message: "Connection closed before session handshake completed."
        })
      );
      this.pendingHandshake = undefined;
    }
    this.rejectPendingRequests(
      new SocketError("CONNECTION_CLOSED", {
        functionName: "handleSocketClosed",
        message: "Connection closed while requests were in flight."
      })
    );
    this.rejectPendingAcks(
      new SocketError("CONNECTION_CLOSED", {
        functionName: "handleSocketClosed",
        message: "Connection closed while chunk acknowledgements were in flight."
      })
    );
    this.connectPromise = undefined;
    this.socket = undefined;
    this.emitEvent("connection.closed", {
      details: { reconnecting: shouldReconnect }
    });
    this.log(shouldReconnect ? "warn" : "info", "connection.closed", {
      reconnecting: shouldReconnect
    });
    if (shouldReconnect) {
      void this.connect();
    }
  }

  private armConnectTimeout(socket: WebSocketLike, reject: (error: Error) => void): void {
    this.clearConnectTimeout();
    this.connectTimeout = setTimeout(() => {
      if (this.socket !== socket || socket.readyState === 1) {
        return;
      }
      const error = new SocketError("CONNECTION_TIMEOUT", {
        functionName: "connect"
      });
      this.emitEvent("connect.failed", {
        details: { phase: "timeout", error: error.message }
      });
      this.log("error", "connect.failed", {
        phase: "timeout",
        error: error.message
      });
      this.pendingHandshake = undefined;
      reject(error);
      socket.close(4008, "connection_timeout");
      this.connectPromise = undefined;
    }, this.connectTimeoutMs);
  }

  private armHandshakeTimeout(socket: WebSocketLike, reject: (error: Error) => void): void {
    this.clearHandshakeTimeout();
    this.handshakeTimeout = setTimeout(() => {
      if (this.socket !== socket || !this.pendingHandshake) {
        return;
      }
      const error = new SocketError("HANDSHAKE_TIMEOUT", {
        functionName: "connect"
      });
      this.emitEvent("handshake.failed", {
        details: { phase: "timeout", error: error.message }
      });
      this.log("error", "handshake.failed", {
        phase: "timeout",
        error: error.message
      });
      this.pendingHandshake = undefined;
      reject(error);
      socket.close(4009, "handshake_timeout");
      this.connectPromise = undefined;
    }, this.handshakeTimeoutMs);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatInterval = setInterval(() => {
      const socket = this.socket;
      if (!socket || !this.snapshot.connected || !this.snapshot.sessionId) {
        return;
      }
      const ping: Envelope = {
        type: "ping",
        sessionId: this.snapshot.sessionId,
        messageId: createRequestId(),
        timestamp: nowMs(),
        payload: {}
      };
      socket.send(JSON.stringify(ping));
      this.emitEvent("heartbeat.sent");
      this.log("debug", "heartbeat.sent");
      this.armPongTimeout(socket);
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
    this.clearPongTimeout();
  }

  private armPongTimeout(socket: WebSocketLike): void {
    this.clearPongTimeout();
    this.pongTimeout = setTimeout(() => {
      if (this.socket !== socket || !socket) {
        return;
      }
      this.rejectPendingRequests(
        new SocketError("PONG_TIMEOUT", {
          functionName: "startHeartbeat"
        })
      );
      this.heartbeatTimeoutCount += 1;
      this.emitMetric("heartbeat.timeout_count", this.heartbeatTimeoutCount);
      this.emitEvent("heartbeat.timeout");
      this.log("warn", "heartbeat.timeout", {
        heartbeatTimeoutCount: this.heartbeatTimeoutCount
      });
      socket.close(4010, "pong_timeout");
    }, this.heartbeatTimeoutMs);
  }

  private clearConnectionTimers(): void {
    this.clearConnectTimeout();
    this.clearHandshakeTimeout();
    this.stopHeartbeat();
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeout) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = undefined;
    }
  }

  private clearHandshakeTimeout(): void {
    if (this.handshakeTimeout) {
      clearTimeout(this.handshakeTimeout);
      this.handshakeTimeout = undefined;
    }
  }

  private clearPongTimeout(): void {
    if (this.pongTimeout) {
      clearTimeout(this.pongTimeout);
      this.pongTimeout = undefined;
    }
  }

  private markInboundActivity(): void {
    this.snapshot = {
      ...this.snapshot,
      lastActivityAt: nowMs()
    };
    this.clearPongTimeout();
  }

  private isDuplicateEnvelope(envelope: Envelope): boolean {
    if (!envelope.messageId) {
      return false;
    }
    if (this.recentMessageIds.has(envelope.messageId)) {
      this.duplicateMessageCount += 1;
      this.emitMetric("duplicate_message_count", this.duplicateMessageCount, {
        requestId: envelope.requestId
      });
      this.emitEvent("message.duplicate_ignored", {
        requestId: envelope.requestId,
        details: { messageId: envelope.messageId, type: envelope.type }
      });
      this.log("warn", "message.duplicate_ignored", {
        messageId: envelope.messageId,
        type: envelope.type
      }, envelope.requestId);
      return true;
    }
    // The recent ID cache protects business hooks and retried responses from
    // being delivered twice after reconnects or server-side retries.
    this.recentMessageIds.add(envelope.messageId);
    this.recentMessageOrder.push(envelope.messageId);
    while (this.recentMessageOrder.length > this.maxRecentMessageIds) {
      const removed = this.recentMessageOrder.shift();
      if (removed) {
        this.recentMessageIds.delete(removed);
      }
    }
    return false;
  }

  private rejectPendingRequests(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  private rejectPendingAcks(error: Error): void {
    for (const pendingAck of this.pendingAcks.values()) {
      clearTimeout(pendingAck.timeout);
      pendingAck.reject(error);
    }
    this.pendingAcks.clear();
  }

  private async invokeOnce<TResponse>(action: string, payload: Record<string, unknown>): Promise<TResponse> {
    await this.connect();
    const socket = this.socket;
    if (!socket) {
      throw new SocketError("SOCKET_NOT_CONNECTED", {
        functionName: "invokeOnce"
      });
    }

    const requestId = createRequestId();
    const envelope: Envelope = {
      type: "request",
      sessionId: this.snapshot.sessionId,
      messageId: createRequestId(),
      requestId,
      timestamp: nowMs(),
      payload: {
        action,
        mode: "request-response",
        ...payload
      }
    };

    return new Promise<TResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        const error = new SocketError("REQUEST_TIMEOUT", {
          functionName: "invokeOnce",
          message: `Request timed out: ${action}`
        });
        this.log("warn", "request.failed", {
          action,
          error: error.message,
          reason: "timeout"
        }, requestId);
        reject(
          error
        );
      }, this.requestTimeoutMs);

      this.pendingRequests.set(requestId, {
        requestId,
        action,
        startedAt: nowMs(),
        resolve: (value) => resolve(value as TResponse),
        reject,
        timeout
      });

      this.emitEvent("request.started", {
        requestId,
        action
      });
      this.log("info", "request.started", {
        action
      }, requestId);
      socket.send(JSON.stringify(envelope));
    });
  }

  private prepareRecoveryReconnect(error: Error): void {
    this.requestRetryCount += 1;
    this.emitMetric("request.retry_count", this.requestRetryCount);
    this.emitEvent("request.retrying", {
      details: { error: error.message }
    });
    this.log("warn", "request.retrying", {
      error: error.message,
      retryCount: this.requestRetryCount
    });
    this.connectPromise = undefined;
    if (this.socket && this.socket.readyState === 1) {
      this.socket.close(4011, getRecoveryCloseReason(error));
    }
  }

  private finalizeInvokeError(action: string, error: Error, recoveryDeadline: number): Error {
    if (isRecoverableInvokeError(error) && nowMs() >= recoveryDeadline) {
      return new SocketError("REQUEST_TIMEOUT", {
        functionName: "invoke",
        message: `Request recovery window exceeded: ${action}`
      });
    }
    return error;
  }

  private async sendAckEnvelope(requestId: string, envelope: Envelope): Promise<Record<string, unknown>> {
    const socket = this.socket;
    if (!socket) {
      throw new SocketError("SOCKET_NOT_CONNECTED", {
        functionName: "sendAckEnvelope"
      });
    }

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingAcks.delete(requestId);
        reject(
          new SocketError("REQUEST_TIMEOUT", {
            functionName: "sendAckEnvelope",
            message: `Chunk acknowledgement timed out: ${requestId}`
          })
        );
      }, this.requestTimeoutMs);

      this.pendingAcks.set(requestId, {
        resolve,
        reject,
        timeout
      });
      socket.send(JSON.stringify(envelope));
    });
  }

  private acceptChunkedResponse(envelope: Envelope<Record<string, unknown>>): void {
    const meta = isRecord(envelope.meta) ? envelope.meta : {};
    const transferId = typeof meta.transferId === "string" ? meta.transferId : undefined;
    const fieldPath = typeof meta.fieldPath === "string" ? meta.fieldPath : undefined;
    const originalType = typeof meta.originalType === "string" ? meta.originalType : undefined;
    const chunkIndex = typeof envelope.payload.chunkIndex === "number" ? envelope.payload.chunkIndex : undefined;
    const totalChunks = typeof meta.totalChunks === "number" ? meta.totalChunks : undefined;
    const chunkData =
      typeof envelope.payload.chunkData === "string" ? envelope.payload.chunkData : getStringAtPath(envelope.payload, fieldPath);
    if (!transferId || !fieldPath || !originalType || chunkIndex === undefined || totalChunks === undefined || chunkData === undefined) {
      return;
    }

    const existing = this.pendingChunkedResponses.get(transferId) ?? {
      requestId: envelope.requestId,
      fieldPath,
      originalType,
      chunks: new Map<number, string>(),
      totalChunks,
      basePayload: structuredClone(envelope.payload)
    };

    existing.chunks.set(chunkIndex, chunkData);
    existing.requestId = envelope.requestId ?? existing.requestId;
    this.pendingChunkedResponses.set(transferId, existing);
  }

  private completeChunkedResponse(envelope: Envelope<Record<string, unknown>>): void {
    const meta = isRecord(envelope.meta) ? envelope.meta : {};
    const transferId = typeof meta.transferId === "string" ? meta.transferId : undefined;
    if (!transferId) {
      return;
    }

    const pendingChunked = this.pendingChunkedResponses.get(transferId);
    if (!pendingChunked || pendingChunked.originalType !== "response" || !pendingChunked.basePayload || !pendingChunked.requestId) {
      return;
    }

    const reconstructed = Array.from({ length: pendingChunked.totalChunks }, (_, index) => pendingChunked.chunks.get(index) ?? "").join("");
    const fullPayload = structuredClone(pendingChunked.basePayload);
    setStringAtPath(fullPayload, pendingChunked.fieldPath, reconstructed);
    const pending = this.pendingRequests.get(pendingChunked.requestId);
    if (pending) {
      clearTimeout(pending.timeout);
      this.pendingRequests.delete(pendingChunked.requestId);
      this.log("debug", "response.reassembled", {
        transferId,
        totalChunks: pendingChunked.totalChunks,
        fieldPath: pendingChunked.fieldPath
      }, pendingChunked.requestId);
      pending.resolve(fullPayload.data);
    }
    this.pendingChunkedResponses.delete(transferId);
  }

  private emitEvent(
    type: SessionMonitorEvent["type"],
    fields: Omit<SessionMonitorEvent, "type" | "at" | "connectionId" | "sessionId"> = {}
  ): void {
    this.onEventCallback({
      type,
      at: nowMs(),
      connectionId: this.snapshot.connectionId,
      sessionId: this.snapshot.sessionId,
      ...fields
    });
  }

  private emitMetric(
    name: SessionMetric["name"],
    value: number,
    fields: Omit<SessionMetric, "name" | "value" | "at" | "connectionId" | "sessionId"> = {}
  ): void {
    this.onMetricCallback({
      name,
      value,
      at: nowMs(),
      connectionId: this.snapshot.connectionId,
      sessionId: this.snapshot.sessionId,
      ...fields
    });
  }

  private log(
    level: ClientDiagnosticLog["level"],
    event: string,
    details?: Record<string, unknown>,
    requestId?: string
  ): void {
    if (!this.detailedLogging && level === "debug") {
      return;
    }
    this.logger({
      source: "client-v1-session-layer",
      level,
      event,
      at: nowMs(),
      connectionId: this.snapshot.connectionId,
      sessionId: this.snapshot.sessionId,
      requestId,
      details
    });
  }
}

function syncEnvelopeTime(payload: unknown): void {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return;
  }
  const serverTime = (payload as Record<string, unknown>).serverTime;
  if (typeof serverTime === "number" && Number.isFinite(serverTime)) {
    syncServerTime(serverTime);
  }
}

function isRecoverableInvokeError(error: Error): boolean {
  if (!(error instanceof SocketError)) {
    return false;
  }
  return (
    error.nameCode === "CONNECTION_CLOSED" ||
    error.nameCode === "SOCKET_NOT_CONNECTED" ||
    error.nameCode === "REQUEST_TIMEOUT" ||
    error.nameCode === "CONNECTION_TIMEOUT" ||
    error.nameCode === "HANDSHAKE_TIMEOUT" ||
    error.nameCode === "WEBSOCKET_ERROR" ||
    error.nameCode === "PONG_TIMEOUT"
  );
}

function getRecoveryCloseReason(error: Error): string {
  if (error instanceof SocketError && error.nameCode === "REQUEST_TIMEOUT") {
    return "request_timeout_recovery";
  }
  return "request_recovery";
}

function toError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new SocketError("INTERNAL_RUNTIME_ERROR", {
    functionName: "toError",
    message: "Unknown runtime failure received while invoking request.",
    details: { error }
  });
}

function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function splitTextByBytes(value: string, maxBytes: number): string[] {
  if (getUtf8ByteLength(value) <= maxBytes) {
    return [value];
  }

  const chunks: string[] = [];
  let current = "";
  for (const char of value) {
    const candidate = current + char;
    if (current && getUtf8ByteLength(candidate) > maxBytes) {
      chunks.push(current);
      current = char;
      continue;
    }
    current = candidate;
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getStringAtPath(record: Record<string, unknown>, fieldPath?: string): string | undefined {
  if (!fieldPath) {
    return undefined;
  }
  const segments = fieldPath.split(".");
  let current: unknown = record;
  for (const segment of segments) {
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return typeof current === "string" ? current : undefined;
}

function setStringAtPath(record: Record<string, unknown>, fieldPath: string, value: string): void {
  const segments = fieldPath.split(".");
  let current: Record<string, unknown> = record;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    const next = current[segment];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }
  current[segments[segments.length - 1]] = value;
}
