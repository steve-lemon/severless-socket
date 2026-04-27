import { SocketError } from "../core/errors.js";
import { nowMs, syncServerTime } from "../core/time.js";
import type { Envelope } from "../core/types.js";
import { createDefaultWebSocketFactory, createRequestId, decodeSocketData } from "./runtime.js";
import type {
  HookEvent,
  InvokeOptions,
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
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface PendingHandshake {
  resolve: () => void;
  reject: (error: Error) => void;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const DEFAULT_RECOVERY_TIMEOUT_MS = 10_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 90_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RECENT_MESSAGE_IDS = 1_000;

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
  private readonly hookListeners = new Set<(hook: HookEvent) => void>();
  private readonly pendingRequests = new Map<string, PendingRequest>();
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
  }

  async connect(): Promise<void> {
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.intentionalClose = false;
    this.snapshot = {
      ...this.snapshot,
      reconnecting: false
    };

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const socket = this.webSocketFactory(this.options.url);
      this.socket = socket;
      this.pendingHandshake = { resolve, reject };
      this.armConnectTimeout(socket, reject);

      socket.onopen = async () => {
        this.clearConnectTimeout();
        this.armHandshakeTimeout(socket, reject);
        try {
          const existingSessionId = await this.sessionStore.getSessionId();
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
          socket.send(JSON.stringify(envelope));
        } catch (error) {
          this.clearHandshakeTimeout();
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
      connected: false,
      reconnecting: false
    };
    this.rejectPendingRequests(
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

  getSnapshot(): SessionSnapshot {
    return { ...this.snapshot };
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
      this.snapshot = {
        ...this.snapshot,
        connected: true,
        reconnecting: false,
        connectionId: typeof envelope.payload.connectionId === "string" ? envelope.payload.connectionId : undefined,
        lastActivityAt: nowMs()
      };
      return;
    }

    if (envelope.type === "session.created" || envelope.type === "session.resumed") {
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
      if (this.pendingHandshake) {
        this.pendingHandshake.resolve();
        this.pendingHandshake = undefined;
      }
      return;
    }

    if (envelope.type === "session.resume_rejected") {
      await this.sessionStore.clearSessionId();
      this.clearHandshakeTimeout();
      if (this.pendingHandshake) {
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
      return;
    }

    if (envelope.type === "response" && envelope.requestId) {
      const pending = this.pendingRequests.get(envelope.requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pendingRequests.delete(envelope.requestId);
        pending.resolve(envelope.payload.data);
      }
      return;
    }

    if (envelope.type === "error" && envelope.requestId) {
      const pending = this.pendingRequests.get(envelope.requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pendingRequests.delete(envelope.requestId);
        pending.reject(SocketError.fromPayload(envelope.payload, "handleMessage"));
      }
      return;
    }

    if (envelope.type === "auth.rejected") {
      await this.sessionStore.clearSessionId();
      const error = SocketError.fromPayload(envelope.payload, "handleMessage");
      this.clearHandshakeTimeout();
      if (this.pendingHandshake) {
        this.pendingHandshake.reject(error);
        this.pendingHandshake = undefined;
      }
      this.rejectPendingRequests(error);
      return;
    }

    if (envelope.type === "business.hook") {
      const hook = envelope.payload as unknown as HookEvent;
      for (const listener of this.hookListeners) {
        listener(hook);
      }
    }
  }

  private handleSocketClosed(): void {
    const shouldReconnect = !this.intentionalClose && this.reconnectEnabled;
    this.clearConnectionTimers();
    this.snapshot = {
      ...this.snapshot,
      connected: false,
      reconnecting: shouldReconnect
    };
    if (this.pendingHandshake) {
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
    this.connectPromise = undefined;
    this.socket = undefined;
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
      return true;
    }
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
        reject(
          new SocketError("REQUEST_TIMEOUT", {
            functionName: "invokeOnce",
            message: `Request timed out: ${action}`
          })
        );
      }, this.requestTimeoutMs);

      this.pendingRequests.set(requestId, {
        requestId,
        action,
        resolve: (value) => resolve(value as TResponse),
        reject,
        timeout
      });

      socket.send(JSON.stringify(envelope));
    });
  }

  private prepareRecoveryReconnect(error: Error): void {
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
