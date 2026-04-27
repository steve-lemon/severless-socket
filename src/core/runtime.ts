import { randomUUID } from "node:crypto";

import { StaticTokenAuthenticator } from "./auth.js";
import { ProfileBusinessHandler, type BusinessHandler, type BusinessHook } from "./business.js";
import { SocketError } from "./errors.js";
import { SessionStorageSupport, StorageNotFoundError, type SessionRecord, type StorageSupportable } from "./storage.js";
import type {
  Authenticator,
  ConnectionState,
  DeliveryMode,
  Envelope,
  ServerConfig,
  SessionState,
  SocketAdapter,
  TransferChunk,
  TransferState
} from "./types.js";
import { ConsoleStructuredLogger, createLogEvent, type StructuredLogger } from "./logger.js";
import { ProfileStorageSupport } from "./storage.js";
import type { Profile } from "../domain/profile.js";
import {
  asNumber,
  asOptionalString,
  asRecord,
  asStringArray,
  byteLength,
  packetizeEnvelope,
  parseEnvelopeText,
  rawToText,
  sha256
} from "./packet.js";

interface RuntimeConnection extends ConnectionState {
  socket: SocketAdapter;
}

export class SessionStore {
  constructor(
    private readonly config: ServerConfig,
    private readonly storage: StorageSupportable<SessionRecord>
  ) {}

  async create(
    userId: string,
    client: SessionState["client"],
    subscriptions: string[] = [],
    authToken?: string
  ): Promise<SessionState> {
    const now = Date.now();
    const id = randomUUID();
    const record = await this.storage.set(id, {
      id,
      type: "session",
      userId,
      client,
      createdAt: now,
      expiresAt: now + this.config.sessionLifetimeMs,
      lastSeenAt: now,
      subscriptions,
      authToken
    });
    return this.toSessionState(record);
  }

  async touch(sessionId: string): Promise<SessionState | undefined> {
    try {
      const record = await this.storage.get(sessionId);
      const touched = await this.storage.set(sessionId, {
        ...record,
        lastSeenAt: Date.now()
      });
      return this.toSessionState(touched);
    } catch (error) {
      if (error instanceof StorageNotFoundError) {
        return undefined;
      }
      throw error;
    }
  }

  async restore(
    sessionId: string,
    expectedUserId: string,
    subscriptions: string[] = [],
    authToken?: string
  ): Promise<SessionState | undefined> {
    let record: SessionRecord;
    try {
      record = await this.storage.get(sessionId);
    } catch (error) {
      if (error instanceof StorageNotFoundError) {
        return undefined;
      }
      throw error;
    }

    if (record.expiresAt <= Date.now()) {
      return undefined;
    }
    if (record.userId !== expectedUserId) {
      return undefined;
    }
    const mergedSubscriptions = [...new Set([...record.subscriptions, ...subscriptions])];
    const updated = await this.storage.set(sessionId, {
      ...record,
      lastSeenAt: Date.now(),
      subscriptions: mergedSubscriptions,
      authToken: authToken ?? record.authToken
    });
    return this.toSessionState(updated);
  }

  async addSubscription(sessionId: string, channel: string): Promise<SessionState | undefined> {
    let record: SessionRecord;
    try {
      record = await this.storage.get(sessionId);
    } catch (error) {
      if (error instanceof StorageNotFoundError) {
        return undefined;
      }
      throw error;
    }
    const updated = await this.storage.set(sessionId, {
      ...record,
      lastSeenAt: Date.now(),
      subscriptions: [...new Set([...record.subscriptions, channel])]
    });
    return this.toSessionState(updated);
  }

  async removeSubscription(sessionId: string, channel: string): Promise<SessionState | undefined> {
    let record: SessionRecord;
    try {
      record = await this.storage.get(sessionId);
    } catch (error) {
      if (error instanceof StorageNotFoundError) {
        return undefined;
      }
      throw error;
    }
    const updated = await this.storage.set(sessionId, {
      ...record,
      lastSeenAt: Date.now(),
      subscriptions: record.subscriptions.filter((entry) => entry !== channel)
    });
    return this.toSessionState(updated);
  }

  async cleanup(): Promise<number> {
    return 0;
  }

  private toSessionState(record: SessionRecord): SessionState {
    return {
      sessionId: record.id,
      userId: record.userId,
      client: record.client,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      lastSeenAt: record.lastSeenAt,
      subscriptions: new Set(record.subscriptions),
      authToken: record.authToken
    };
  }
}

export class ChannelHub {
  private readonly subscribers = new Map<string, Set<string>>();

  subscribe(channel: string, socketId: string): number {
    const sockets = this.subscribers.get(channel) ?? new Set<string>();
    sockets.add(socketId);
    this.subscribers.set(channel, sockets);
    return sockets.size;
  }

  unsubscribe(channel: string, socketId: string): number {
    const sockets = this.subscribers.get(channel);
    if (!sockets) {
      return 0;
    }
    sockets.delete(socketId);
    if (sockets.size === 0) {
      this.subscribers.delete(channel);
      return 0;
    }
    return sockets.size;
  }

  recipients(channel: string): string[] {
    return [...(this.subscribers.get(channel) ?? new Set<string>())];
  }

  detach(socketId: string): void {
    for (const [channel, sockets] of this.subscribers.entries()) {
      sockets.delete(socketId);
      if (sockets.size === 0) {
        this.subscribers.delete(channel);
      }
    }
  }
}

export class TransferStore {
  private readonly transfers = new Map<string, TransferState>();

  acceptChunk(sessionId: string, type: string, chunk: TransferChunk): { state: TransferState; completed: boolean } {
    const existing = this.transfers.get(chunk.transferId);
    const state =
      existing ??
      {
        transferId: chunk.transferId,
        sessionId,
        type,
        totalChunks: chunk.totalChunks,
        totalSize: chunk.totalSize,
        receivedChunks: new Map<number, string>(),
        createdAt: Date.now()
      };

    state.receivedChunks.set(chunk.chunkIndex, chunk.data);
    this.transfers.set(chunk.transferId, state);
    return { state, completed: state.receivedChunks.size === state.totalChunks };
  }

  consumeCompleted(transferId: string): { payload: string; state: TransferState } | undefined {
    const state = this.transfers.get(transferId);
    if (!state || state.receivedChunks.size !== state.totalChunks) {
      return undefined;
    }
    const ordered = Array.from({ length: state.totalChunks }, (_, index) => state.receivedChunks.get(index) ?? "");
    this.transfers.delete(transferId);
    return { payload: ordered.join(""), state };
  }
}

export class ServerRuntime {
  private readonly sessionStore: SessionStore;
  private readonly channelHub = new ChannelHub();
  private readonly transferStore = new TransferStore();
  private readonly connections = new Map<string, RuntimeConnection>();
  private readonly authenticator: Authenticator;
  private readonly logger: StructuredLogger;
  private readonly businessHandlers: BusinessHandler[];

  constructor(
    private readonly config: ServerConfig,
    options: {
      authenticator?: Authenticator;
      logger?: StructuredLogger;
      sessionStorage?: StorageSupportable<SessionRecord>;
      profileStorage?: StorageSupportable<Profile>;
      businessHandlers?: BusinessHandler[];
    } = {}
  ) {
    this.authenticator = options.authenticator ?? new StaticTokenAuthenticator();
    this.logger = options.logger ?? new ConsoleStructuredLogger();
    this.sessionStore = new SessionStore(config, options.sessionStorage ?? new SessionStorageSupport());
    const defaultProfileHandler = new ProfileBusinessHandler(
      options.profileStorage ?? (new ProfileStorageSupport() as unknown as StorageSupportable<Profile>)
    );
    this.businessHandlers = options.businessHandlers ?? [defaultProfileHandler];
  }

  openConnection(socket: SocketAdapter): RuntimeConnection {
    const now = Date.now();
    const connection: RuntimeConnection = {
      connectionId: socket.id,
      socket,
      connectedAt: now,
      lastActivityAt: now,
      role: "primary"
    };
    this.connections.set(socket.id, connection);
    this.logger.log(
      createLogEvent("mock-server", "lifecycle", "connection.opened", {
        connectionId: connection.connectionId,
        details: {
          remoteAddress: socket.remoteAddress,
          reusable: false
        }
      })
    );

    this.send(connection, {
      type: "server.ready",
      messageId: `srv-${randomUUID()}`,
      timestamp: now,
      payload: {
        connectionId: connection.connectionId,
        idleTimeoutMs: this.config.idleTimeoutMs,
        maxSessionLifetimeMs: this.config.sessionLifetimeMs,
        maxPacketBytes: this.config.maxPacketBytes,
        chunkPayloadBytes: this.config.chunkPayloadBytes,
        features: ["session.resume", "pubsub", "chunk-transfer", "request-response", "auto-chunk-text"]
      }
    });

    return connection;
  }

  closeConnection(socketId: string, code: number, reason: string): void {
    const connection = this.connections.get(socketId);
    if (!connection) {
      return;
    }
    this.channelHub.detach(socketId);
    this.connections.delete(socketId);
    this.logger.log(
      createLogEvent("mock-server", "lifecycle", "connection.closed", {
        connectionId: connection.connectionId,
        sessionId: connection.sessionId,
        details: { code, reason, reusable: false }
      })
    );
  }

  async handleIncoming(socketId: string, raw: string | Buffer | Uint8Array | ArrayBuffer | Buffer[]): Promise<void> {
    const connection = this.connections.get(socketId);
    if (!connection) {
      return;
    }
    const traceId = randomUUID();
    connection.lastActivityAt = Date.now();
    const text = rawToText(raw);
    const packetBytes = byteLength(text);

    if (packetBytes > this.config.maxPacketBytes) {
      this.sendError(
        connection,
        undefined,
        new SocketError({
          statusCode: 413,
          nameCode: "PACKET_TOO_LARGE",
          message: `Packet size ${packetBytes} bytes exceeds max ${this.config.maxPacketBytes} bytes. Use chunk.send or reduce payload size.`,
          functionName: "handleIncoming",
          retryable: false
        })
      );
      return;
    }

    const envelope = parseEnvelopeText(text);
    if (!envelope) {
      this.sendError(
        connection,
        undefined,
        new SocketError({
          statusCode: 400,
          nameCode: "PROTOCOL_INVALID_JSON",
          message: "Message must be valid JSON.",
          functionName: "handleIncoming",
          retryable: false
        })
      );
      return;
    }

    const messageId = envelope.messageId ?? `msg-${randomUUID()}`;
    this.logger.log(
      createLogEvent("mock-server", "inbound", "message.received", {
        connectionId: connection.connectionId,
        sessionId: connection.sessionId,
        messageId,
        requestId: envelope.requestId,
        traceId,
        details: { type: envelope.type, packetBytes }
      })
    );

    switch (envelope.type) {
      case "session.init":
        await this.handleSessionInit(connection, messageId, envelope, traceId);
        return;
      case "session.resume":
        await this.handleSessionResume(connection, messageId, envelope, traceId);
        return;
      case "ping":
        await this.handlePing(connection, messageId, envelope, traceId);
        return;
      case "subscribe":
        await this.handleSubscribe(connection, messageId, envelope, traceId);
        return;
      case "unsubscribe":
        await this.handleUnsubscribe(connection, messageId, envelope, traceId);
        return;
      case "publish":
        await this.handlePublish(connection, messageId, envelope, traceId);
        return;
      case "request":
        await this.handleRequest(connection, messageId, envelope, traceId);
        return;
      case "chunk.send":
        await this.handleChunk(connection, messageId, envelope, traceId);
        return;
      default:
        await this.handleCustomEvent(connection, messageId, envelope, traceId);
    }
  }

  async tick(): Promise<void> {
    const now = Date.now();
    for (const connection of this.connections.values()) {
      const idleFor = now - connection.lastActivityAt;
      if (idleFor >= this.config.idleTimeoutMs) {
        this.send(connection, {
          type: "server.disconnecting",
          sessionId: connection.sessionId,
          messageId: `srv-${randomUUID()}`,
          timestamp: now,
          payload: { reason: "idle_timeout", idleForMs: idleFor }
        });
        connection.socket.close(4000, "idle_timeout");
        continue;
      }
      if (connection.connectedAt + this.config.sessionLifetimeMs <= now) {
        this.send(connection, {
          type: "server.disconnecting",
          sessionId: connection.sessionId,
          messageId: `srv-${randomUUID()}`,
          timestamp: now,
          payload: { reason: "max_connection_lifetime" }
        });
        connection.socket.close(4001, "max_connection_lifetime");
      }
    }

    const removedSessions = await this.sessionStore.cleanup();
    if (removedSessions > 0) {
      this.logger.log(createLogEvent("mock-server", "decision", "session.cleanup", { details: { removedSessions } }));
    }
  }

  private async handleSessionInit(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const payload = asRecord(envelope.payload);
    const auth = this.authenticator.authenticate({ token: asOptionalString(payload.authToken) });
    if (!auth.accepted || !auth.userId) {
      this.sendAuthRejected(
        connection,
        messageId,
        new SocketError({
          statusCode: 401,
          nameCode: "AUTH_REJECTED",
          message: auth.reasonCode ?? "Authentication was rejected.",
          functionName: "handleSessionInit",
          retryable: auth.retryable ?? false
        }),
        traceId
      );
      return;
    }
    const subscriptions = asStringArray(payload.subscriptions);
    const client = normalizeClient(payload.client);
    const session = await this.sessionStore.create(auth.userId, client, subscriptions, asOptionalString(payload.authToken));
    connection.sessionId = session.sessionId;
    for (const channel of subscriptions) {
      this.channelHub.subscribe(channel, connection.socket.id);
    }
    this.send(connection, {
      type: "session.created",
      sessionId: session.sessionId,
      requestId: messageId,
      messageId: `srv-${randomUUID()}`,
      timestamp: Date.now(),
      payload: {
        sessionId: session.sessionId,
        resumed: false,
        expiresInMs: session.expiresAt - Date.now(),
        subscriptions: [...session.subscriptions]
      }
    }, traceId);
  }

  private async handleSessionResume(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const payload = asRecord(envelope.payload);
    const auth = this.authenticator.authenticate({ token: asOptionalString(payload.authToken), sessionId: envelope.sessionId });
    if (!auth.accepted || !auth.userId) {
      this.sendAuthRejected(
        connection,
        messageId,
        new SocketError({
          statusCode: 401,
          nameCode: "AUTH_REJECTED",
          message: auth.reasonCode ?? "Authentication was rejected.",
          functionName: "handleSessionResume",
          retryable: auth.retryable ?? false
        }),
        traceId
      );
      return;
    }
    const sessionId = envelope.sessionId ?? asOptionalString(payload.sessionId);
    if (!sessionId) {
      this.sendError(
        connection,
        messageId,
        new SocketError({
          statusCode: 400,
          nameCode: "SESSION_MISSING_ID",
          message: "session.resume requires a sessionId.",
          functionName: "handleSessionResume",
          retryable: false
        })
      );
      return;
    }
    const session = await this.sessionStore.restore(
      sessionId,
      auth.userId,
      asStringArray(payload.subscriptions),
      asOptionalString(payload.authToken)
    );
    if (!session) {
      this.send(connection, {
        type: "session.resume_rejected",
        requestId: messageId,
        messageId: `srv-${randomUUID()}`,
        timestamp: Date.now(),
        payload: { sessionId, reason: "missing_expired_or_user_mismatch" }
      }, traceId);
      return;
    }
    connection.sessionId = session.sessionId;
    for (const channel of session.subscriptions) {
      this.channelHub.subscribe(channel, connection.socket.id);
    }
    this.send(connection, {
      type: "session.resumed",
      sessionId: session.sessionId,
      requestId: messageId,
      messageId: `srv-${randomUUID()}`,
      timestamp: Date.now(),
      payload: {
        sessionId: session.sessionId,
        resumed: true,
        expiresInMs: session.expiresAt - Date.now(),
        subscriptions: [...session.subscriptions]
      }
    }, traceId);
  }

  private async handlePing(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const session = await this.requireSession(connection, messageId);
    if (!session) {
      return;
    }
    setTimeout(() => {
      if (!connection.socket.isOpen) {
        return;
      }
      void this.sessionStore.touch(session.sessionId);
      this.send(connection, {
        type: "pong",
        sessionId: session.sessionId,
        requestId: messageId,
        messageId: `srv-${randomUUID()}`,
        timestamp: Date.now(),
        payload: { serverTime: Date.now(), echo: envelope.payload ?? {} }
      }, traceId);
    }, this.config.heartbeatAckDelayMs);
  }

  private async handleSubscribe(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const session = await this.requireSession(connection, messageId);
    if (!session) {
      return;
    }
    const payload = asRecord(envelope.payload);
    const channel = asOptionalString(payload.channel) ?? envelope.channel;
    if (!channel) {
      this.sendError(
        connection,
        messageId,
        new SocketError({
          statusCode: 400,
          nameCode: "CHANNEL_REQUIRED",
          message: "subscribe requires a channel.",
          functionName: "handleSubscribe",
          retryable: false
        })
      );
      return;
    }
    await this.sessionStore.addSubscription(session.sessionId, channel);
    const subscriberCount = this.channelHub.subscribe(channel, connection.socket.id);
    this.send(connection, {
      type: "subscribed",
      sessionId: session.sessionId,
      requestId: messageId,
      channel,
      messageId: `srv-${randomUUID()}`,
      timestamp: Date.now(),
      payload: { channel, subscriberCount }
    }, traceId);
  }

  private async handleUnsubscribe(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const session = await this.requireSession(connection, messageId);
    if (!session) {
      return;
    }
    const payload = asRecord(envelope.payload);
    const channel = asOptionalString(payload.channel) ?? envelope.channel;
    if (!channel) {
      this.sendError(
        connection,
        messageId,
        new SocketError({
          statusCode: 400,
          nameCode: "CHANNEL_REQUIRED",
          message: "unsubscribe requires a channel.",
          functionName: "handleUnsubscribe",
          retryable: false
        })
      );
      return;
    }
    await this.sessionStore.removeSubscription(session.sessionId, channel);
    const subscriberCount = this.channelHub.unsubscribe(channel, connection.socket.id);
    this.send(connection, {
      type: "unsubscribed",
      sessionId: session.sessionId,
      requestId: messageId,
      channel,
      messageId: `srv-${randomUUID()}`,
      timestamp: Date.now(),
      payload: { channel, subscriberCount }
    }, traceId);
  }

  private async handlePublish(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const session = await this.requireSession(connection, messageId);
    if (!session) {
      return;
    }
    const payload = asRecord(envelope.payload);
    const channel = envelope.channel ?? asOptionalString(payload.channel);
    if (!channel) {
      this.sendError(
        connection,
        messageId,
        new SocketError({
          statusCode: 400,
          nameCode: "CHANNEL_REQUIRED",
          message: "publish requires a channel.",
          functionName: "handlePublish",
          retryable: false
        })
      );
      return;
    }
    let delivered = 0;
    for (const recipientId of this.channelHub.recipients(channel)) {
      if (recipientId === connection.socket.id) {
        continue;
      }
      const recipient = this.connections.get(recipientId);
      if (!recipient) {
        continue;
      }
      this.send(recipient, {
        type: "channel.message",
        sessionId: session.sessionId,
        channel,
        requestId: messageId,
        messageId: `fanout-${randomUUID()}`,
        timestamp: Date.now(),
        payload: { fromSessionId: session.sessionId, data: payload.data ?? envelope.payload }
      }, traceId);
      delivered += 1;
    }
    this.send(connection, {
      type: "published",
      sessionId: session.sessionId,
      channel,
      requestId: messageId,
      messageId: `srv-${randomUUID()}`,
      timestamp: Date.now(),
      payload: { channel, delivered }
    }, traceId);
  }

  private async handleRequest(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const session = await this.requireSession(connection, messageId);
    if (!session) {
      return;
    }
    const payload = asRecord(envelope.payload);
    const action = asOptionalString(payload.action) ?? "echo";
    const mode = normalizeDeliveryMode(payload.mode);
    const correlationId = envelope.requestId ?? messageId;
    if (mode === "ack-required") {
      this.send(connection, {
        type: "ack",
        sessionId: session.sessionId,
        requestId: correlationId,
        messageId: `ack-${randomUUID()}`,
        timestamp: Date.now(),
        payload: { accepted: true }
      }, traceId);
    }
    const businessHandler = this.businessHandlers.find((handler) => handler.canHandle(action));
    if (businessHandler) {
      const result = await businessHandler.handle({
        session,
        action,
        payload
      });
      this.send(connection, {
        type: "response",
        sessionId: session.sessionId,
        requestId: correlationId,
        messageId: `res-${randomUUID()}`,
        timestamp: Date.now(),
        payload: {
          action,
          mode,
          serverTime: Date.now(),
          contextIsStateless: true,
          data: result.data
        }
      }, traceId);

      for (const hook of result.hooks ?? []) {
        this.broadcastHookToSession(session.sessionId, hook, traceId);
      }
      return;
    }

    this.send(connection, {
      type: "response",
      sessionId: session.sessionId,
      requestId: correlationId,
      messageId: `res-${randomUUID()}`,
      timestamp: Date.now(),
      payload: {
        action,
        mode,
        serverTime: Date.now(),
        contextIsStateless: true,
        echoed: action === "echo-large-text" ? buildLargeText(payload) : payload.data ?? envelope.payload
      }
    }, traceId);
  }

  private async handleChunk(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const session = await this.requireSession(connection, messageId);
    if (!session) {
      return;
    }
    const payload = asRecord(envelope.payload);
    const transferId = asOptionalString(payload.transferId);
    const chunkIndex = asNumber(payload.chunkIndex);
    const totalChunks = asNumber(payload.totalChunks);
    const totalSize = asNumber(payload.totalSize);
    const data = asOptionalString(payload.data);
    if (!transferId || chunkIndex === undefined || totalChunks === undefined || totalSize === undefined || data === undefined) {
      this.sendError(
        connection,
        messageId,
        new SocketError({
          statusCode: 422,
          nameCode: "CHUNK_INVALID_PAYLOAD",
          message: "chunk.send payload is incomplete.",
          functionName: "handleChunk",
          retryable: false
        })
      );
      return;
    }
    const result = this.transferStore.acceptChunk(session.sessionId, envelope.type, {
      transferId,
      chunkIndex,
      totalChunks,
      totalSize,
      data,
      checksum: sha256(data)
    });
    this.send(connection, {
      type: "chunk.ack",
      sessionId: session.sessionId,
      requestId: messageId,
      messageId: `chunk-ack-${randomUUID()}`,
      timestamp: Date.now(),
      payload: {
        transferId,
        chunkIndex,
        receivedChunks: result.state.receivedChunks.size,
        totalChunks,
        completed: result.completed
      }
    }, traceId);

    if (!result.completed) {
      return;
    }
    const completed = this.transferStore.consumeCompleted(transferId);
    if (!completed) {
      return;
    }
    this.send(connection, {
      type: "chunk.complete",
      sessionId: session.sessionId,
      requestId: messageId,
      messageId: `chunk-complete-${randomUUID()}`,
      timestamp: Date.now(),
      payload: {
        transferId,
        totalChunks,
        totalSize,
        checksum: sha256(completed.payload),
        preview: completed.payload.slice(0, 120)
      }
    }, traceId);
  }

  private async handleCustomEvent(
    connection: RuntimeConnection,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const session = await this.requireSession(connection, messageId);
    if (!session) {
      return;
    }
    this.send(connection, {
      type: "event.accepted",
      sessionId: session.sessionId,
      requestId: messageId,
      messageId: `evt-${randomUUID()}`,
      timestamp: Date.now(),
      payload: { originalType: envelope.type, statelessHandler: true }
    }, traceId);
  }

  private async requireSession(connection: RuntimeConnection, messageId: string): Promise<SessionState | undefined> {
    if (!connection.sessionId) {
      this.sendError(
        connection,
        messageId,
        new SocketError({
          statusCode: 401,
          nameCode: "SESSION_REQUIRED",
          message: "Initialize or resume a session first.",
          functionName: "requireSession",
          retryable: true
        })
      );
      return undefined;
    }
    const session = await this.sessionStore.touch(connection.sessionId);
    if (!session) {
      this.sendError(
        connection,
        messageId,
        new SocketError({
          statusCode: 410,
          nameCode: "SESSION_EXPIRED",
          message: "Session is missing or expired.",
          functionName: "requireSession",
          retryable: true
        })
      );
      return undefined;
    }
    return session;
  }

  private broadcastHookToSession(sessionId: string, hook: BusinessHook, traceId: string): void {
    for (const connection of this.connections.values()) {
      if (connection.sessionId !== sessionId) {
        continue;
      }
      this.send(connection, {
        type: "business.hook",
        sessionId,
        messageId: `hook-${randomUUID()}`,
        timestamp: Date.now(),
        payload: hook
      }, traceId);
    }
  }

  private send(connection: RuntimeConnection, envelope: Envelope, traceId?: string): void {
    if (!connection.socket.isOpen) {
      return;
    }
    const packetized = packetizeEnvelope(envelope, {
      maxPacketBytes: this.config.maxPacketBytes,
      chunkPayloadBytes: this.config.chunkPayloadBytes
    });
    if (!packetized) {
      const fallback = createErrorEnvelope(
        envelope.requestId,
        new SocketError({
          statusCode: 413,
          nameCode: "PACKET_UNSPLITTABLE",
          message: `Outgoing packet exceeds max ${this.config.maxPacketBytes} bytes and could not be chunked automatically.`,
          functionName: "send",
          retryable: false
        })
      );
      connection.socket.send(JSON.stringify(fallback));
      return;
    }
    for (const item of packetized) {
      const serialized = JSON.stringify(item);
      connection.socket.send(serialized);
      this.logger.log(
        createLogEvent("mock-server", "outbound", "message.sent", {
          connectionId: connection.connectionId,
          sessionId: connection.sessionId,
          requestId: item.requestId,
          messageId: item.messageId,
          traceId,
          details: {
            type: item.type,
            packetBytes: byteLength(serialized)
          }
        })
      );
    }
  }

  private sendError(connection: RuntimeConnection, requestId: string | undefined, error: SocketError): void {
    this.send(connection, createErrorEnvelope(requestId, error));
  }

  private sendAuthRejected(
    connection: RuntimeConnection,
    requestId: string | undefined,
    error: SocketError,
    traceId: string
  ): void {
    this.send(connection, {
      type: "auth.rejected",
      requestId,
      messageId: `auth-${randomUUID()}`,
      timestamp: Date.now(),
      payload: error.toPayload()
    }, traceId);
    connection.socket.close(4002, error.nameCode);
  }
}

function createErrorEnvelope(requestId: string | undefined, error: SocketError): Envelope {
  return {
    type: "error",
    requestId,
    messageId: `err-${randomUUID()}`,
    timestamp: Date.now(),
    payload: error.toPayload()
  };
}

function normalizeClient(value: unknown): SessionState["client"] {
  return value === "browser" || value === "node" ? value : "unknown";
}

function normalizeDeliveryMode(value: unknown): DeliveryMode {
  return value === "ack-required" || value === "request-response" ? value : "fire-and-forget";
}

function buildLargeText(payload: Record<string, unknown>): string | unknown {
  if (typeof payload.text === "string") {
    return payload.text;
  }
  const repeat = asNumber(payload.repeat);
  const char = asOptionalString(payload.char) ?? "x";
  if (repeat !== undefined && repeat > 0) {
    return char.repeat(repeat);
  }
  return payload.data ?? payload;
}
