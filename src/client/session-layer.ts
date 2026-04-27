import { SocketError } from "../core/errors.js";
import { nowMs, syncServerTime } from "../core/time.js";
import type { Envelope } from "../core/types.js";
import { createDefaultWebSocketFactory, createRequestId, decodeSocketData } from "./runtime.js";
import type { HookEvent, SessionLayerOptions, SessionReferenceStore, SessionSnapshot, WebSocketLike } from "./types.js";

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
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface PendingHandshake {
  resolve: () => void;
  reject: (error: Error) => void;
}

export class SessionClientLayer {
  private readonly requestTimeoutMs: number;
  private readonly sessionStore: SessionReferenceStore;
  private readonly webSocketFactory: (url: string) => WebSocketLike;
  private readonly hookListeners = new Set<(hook: HookEvent) => void>();
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly reconnectEnabled: boolean;

  private socket?: WebSocketLike;
  private snapshot: SessionSnapshot = { connected: false };
  private intentionalClose = false;
  private connectPromise?: Promise<void>;
  private pendingHandshake?: PendingHandshake;

  constructor(private readonly options: SessionLayerOptions) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5_000;
    this.sessionStore = options.sessionStore ?? new MemorySessionReferenceStore();
    this.reconnectEnabled = options.reconnect ?? true;
    this.webSocketFactory = options.webSocketFactory ?? createDefaultWebSocketFactory();
  }

  async connect(): Promise<void> {
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.intentionalClose = false;
    this.connectPromise = new Promise<void>((resolve, reject) => {
      const socket = this.webSocketFactory(this.options.url);
      this.socket = socket;
      this.pendingHandshake = { resolve, reject };

      socket.onopen = async () => {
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
          reject(
            SocketError.wrap(error, "HANDSHAKE_PREPARE_FAILED", {
              functionName: "connect"
            })
          );
        }
      };

      socket.onmessage = (event) => {
        void this.handleMessage(event.data);
      };

      socket.onclose = () => {
        this.snapshot = {
          ...this.snapshot,
          connected: false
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
        this.connectPromise = undefined;
        if (!this.intentionalClose && this.reconnectEnabled) {
          void this.connect();
        }
      };

      socket.onerror = (event) => {
        reject(
          SocketError.wrap(event, "WEBSOCKET_ERROR", {
            functionName: "connect"
          })
        );
      };
    });

    return this.connectPromise;
  }

  async disconnect(): Promise<void> {
    this.intentionalClose = true;
    this.connectPromise = undefined;
    if (this.socket) {
      this.socket.close(1000, "client_disconnect");
      this.socket = undefined;
    }
    this.snapshot = {
      ...this.snapshot,
      connected: false
    };
    this.rejectPendingRequests(
      new SocketError("CLIENT_DISCONNECTED", {
        functionName: "disconnect"
      })
    );
  }

  async invoke<TResponse>(action: string, payload: Record<string, unknown>): Promise<TResponse> {
    await this.connect();
    const socket = this.socket;
    if (!socket) {
      throw new SocketError("SOCKET_NOT_CONNECTED", {
        functionName: "invoke"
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
            functionName: "invoke",
            message: `Request timed out: ${action}`
          })
        );
      }, this.requestTimeoutMs);

      this.pendingRequests.set(requestId, {
        resolve: (value) => resolve(value as TResponse),
        reject,
        timeout
      });

      socket.send(JSON.stringify(envelope));
    });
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
    const text = decodeSocketData(raw);
    const envelope = JSON.parse(text) as Envelope<Record<string, unknown>>;

    if (envelope.type === "server.ready") {
      syncEnvelopeTime(envelope.payload);
      this.snapshot = {
        ...this.snapshot,
        connected: true,
        connectionId: typeof envelope.payload.connectionId === "string" ? envelope.payload.connectionId : undefined
      };
      return;
    }

    if (envelope.type === "session.created" || envelope.type === "session.resumed") {
      syncEnvelopeTime(envelope.payload);
      const sessionId = typeof envelope.sessionId === "string" ? envelope.sessionId : undefined;
      if (sessionId) {
        await this.sessionStore.setSessionId(sessionId);
      }
      this.snapshot = {
        ...this.snapshot,
        sessionId,
        connected: true
      };
      if (this.pendingHandshake) {
        this.pendingHandshake.resolve();
        this.pendingHandshake = undefined;
      }
      return;
    }

    if (envelope.type === "response" && envelope.requestId) {
      syncEnvelopeTime(envelope.payload);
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
      syncEnvelopeTime(envelope.payload);
      await this.sessionStore.clearSessionId();
      const error = SocketError.fromPayload(envelope.payload, "handleMessage");
      if (this.pendingHandshake) {
        this.pendingHandshake.reject(error);
        this.pendingHandshake = undefined;
      }
      this.rejectPendingRequests(error);
      return;
    }

    if (envelope.type === "business.hook") {
      syncEnvelopeTime(envelope.payload);
      const hook = envelope.payload as unknown as HookEvent;
      for (const listener of this.hookListeners) {
        listener(hook);
      }
    }
  }

  private rejectPendingRequests(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pendingRequests.clear();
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
