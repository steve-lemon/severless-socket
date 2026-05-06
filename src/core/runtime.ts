import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { StaticTokenAuthenticator } from "./auth.js";
import {
  ChatBusinessHandler,
  ProfileBusinessHandler,
  type BusinessHandler,
  type BusinessHook,
  type HeartbeatHintProvider
} from "./business.js";
import { SocketError } from "./errors.js";
import {
  ChatRoomStorageSupport,
  ProfileStorageSupport,
  SessionStorageSupport,
  StorageNotFoundError,
  type ChatRoomRecord,
  type SessionRecord,
  type StorageSupportable
} from "./storage.js";
import { nowMs } from "./time.js";
import type {
  Authenticator,
  ConnectionState,
  DeliveryMode,
  Envelope,
  MockFaultClosePlan,
  MockFaultProfile,
  MockFaultSnapshot,
  ServerConfig,
  SessionState,
  SocketAdapter,
  TransferChunk,
  TransferState
} from "./types.js";
import { ConsoleStructuredLogger, createLogEvent, type StructuredLogger } from "./logger.js";
import type { Profile } from "../domain/profile.js";
import type { ChatRoom } from "../domain/chat.js";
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

interface RuntimeMockFaultState {
  outboundDelayMs: number;
  dropNextPongCount: number;
  dropNextTailHookCount: number;
  closeOnNextRequest?: MockFaultClosePlan;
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
    const now = nowMs();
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
        lastSeenAt: nowMs()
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

    if (record.expiresAt <= nowMs()) {
      return undefined;
    }
    if (record.userId !== expectedUserId) {
      return undefined;
    }
    const mergedSubscriptions = [...new Set([...record.subscriptions, ...subscriptions])];
    const updated = await this.storage.set(sessionId, {
      ...record,
      lastSeenAt: nowMs(),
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
      lastSeenAt: nowMs(),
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
      lastSeenAt: nowMs(),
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
  private tempRootPromise?: Promise<string>;

  async acceptChunk(sessionId: string, type: string, chunk: TransferChunk): Promise<{ state: TransferState; completed: boolean }> {
    let state = this.transfers.get(chunk.transferId);
    if (!state) {
      state = {
        transferId: chunk.transferId,
        sessionId,
        type,
        totalChunks: chunk.totalChunks,
        totalSize: chunk.totalSize,
        receivedChunks: new Map<number, string>(),
        createdAt: nowMs(),
        fieldPath: chunk.fieldPath,
        contentType: chunk.contentType,
        filePaths: []
      };
      this.transfers.set(chunk.transferId, state);
    }
    const filePath = await this.writeChunkToTempFile(chunk);
    state.receivedChunks.set(chunk.chunkIndex, chunk.data);
    state.filePaths = state.filePaths ?? [];
    state.filePaths[chunk.chunkIndex] = filePath;
    return { state, completed: state.receivedChunks.size === state.totalChunks };
  }

  async consumeCompleted(
    transferId: string
  ): Promise<{ payload: string; state: TransferState; checksum: string; filePaths: string[] } | undefined> {
    const state = this.transfers.get(transferId);
    if (!state || state.receivedChunks.size !== state.totalChunks) {
      return undefined;
    }
    const ordered = await Promise.all(
      Array.from({ length: state.totalChunks }, async (_, index) => {
        const filePath = state.filePaths?.[index];
        if (filePath) {
          return readFile(filePath, "utf8");
        }
        return state.receivedChunks.get(index) ?? "";
      })
    );
    const payload = ordered.join("");
    const filePaths = [...(state.filePaths ?? [])];
    const checksum = sha256(payload);
    this.transfers.delete(transferId);
    await this.cleanupTransferFiles(filePaths);
    return { payload, state, checksum, filePaths };
  }

  async peekCompleted(
    transferId: string
  ): Promise<{ payload: string; state: TransferState; checksum: string; filePaths: string[] } | undefined> {
    const state = this.transfers.get(transferId);
    if (!state) {
      return undefined;
    }
    if (state.receivedChunks.size !== state.totalChunks) {
      return undefined;
    }
    const ordered = await Promise.all(
      Array.from({ length: state.totalChunks }, async (_, index) => {
        const filePath = state.filePaths?.[index];
        if (filePath) {
          return readFile(filePath, "utf8");
        }
        return state.receivedChunks.get(index) ?? "";
      })
    );
    const payload = ordered.join("");
    return {
      payload,
      state,
      checksum: sha256(payload),
      filePaths: [...(state.filePaths ?? [])]
    };
  }

  private async getTempRoot(): Promise<string> {
    if (!this.tempRootPromise) {
      this.tempRootPromise = mkdtemp(join(tmpdir(), "serverless-socket-transfer-"));
    }
    return this.tempRootPromise;
  }

  private async writeChunkToTempFile(chunk: TransferChunk): Promise<string> {
    const root = await this.getTempRoot();
    const directory = join(root, chunk.transferId);
    await mkdir(directory, { recursive: true });
    const filePath = join(directory, `chunk-${chunk.chunkIndex}.part`);
    await writeFile(filePath, chunk.data, "utf8");
    return filePath;
  }

  private async cleanupTransferFiles(filePaths: string[]): Promise<void> {
    if (filePaths.length === 0) {
      return;
    }
    const directory = join(filePaths[0] ?? "", "..");
    await rm(directory, { recursive: true, force: true });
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
  private readonly heartbeatHintProviders: HeartbeatHintProvider[];
  private readonly mockConnectionFaults = new Map<string, RuntimeMockFaultState>();

  constructor(
    private readonly config: ServerConfig,
    options: {
      authenticator?: Authenticator;
      logger?: StructuredLogger;
      sessionStorage?: StorageSupportable<SessionRecord>;
      profileStorage?: StorageSupportable<Profile>;
      chatRoomStorage?: StorageSupportable<ChatRoomRecord>;
      businessHandlers?: BusinessHandler[];
    } = {}
  ) {
    this.authenticator = options.authenticator ?? new StaticTokenAuthenticator();
    this.logger = options.logger ?? new ConsoleStructuredLogger();
    this.sessionStore = new SessionStore(config, options.sessionStorage ?? new SessionStorageSupport());
    const defaultProfileHandler = new ProfileBusinessHandler(
      options.profileStorage ?? (new ProfileStorageSupport() as unknown as StorageSupportable<Profile>)
    );
    const defaultChatHandler = new ChatBusinessHandler(
      options.chatRoomStorage ?? (new ChatRoomStorageSupport() as unknown as StorageSupportable<ChatRoom>)
    );
    this.businessHandlers = options.businessHandlers ?? [defaultProfileHandler, defaultChatHandler];
    this.heartbeatHintProviders = this.businessHandlers.filter(
      (handler): handler is BusinessHandler & HeartbeatHintProvider => "getHeartbeatHints" in handler
    );
  }

  openConnection(socket: SocketAdapter): RuntimeConnection {
    const now = nowMs();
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
        serverTime: now,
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
    this.mockConnectionFaults.delete(connection.connectionId);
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
    connection.lastActivityAt = nowMs();
    const text = rawToText(raw);
    const packetBytes = byteLength(text);

    if (packetBytes > this.config.maxPacketBytes) {
      this.sendError(
        connection,
        undefined,
        new SocketError("PACKET_TOO_LARGE", {
          message: `Packet size ${packetBytes} bytes exceeds max ${this.config.maxPacketBytes} bytes. Use chunk.send or reduce payload size.`,
          functionName: "handleIncoming"
        })
      );
      return;
    }

    const envelope = parseEnvelopeText(text);
    if (!envelope) {
      this.sendError(
        connection,
        undefined,
        new SocketError("PROTOCOL_INVALID_JSON", {
          functionName: "handleIncoming"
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
    const now = nowMs();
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
        new SocketError("AUTH_REJECTED", {
          message: auth.reasonCode ?? "Authentication was rejected.",
          functionName: "handleSessionInit"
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
      timestamp: nowMs(),
      payload: {
        sessionId: session.sessionId,
        resumed: false,
        expiresInMs: session.expiresAt - nowMs(),
        subscriptions: [...session.subscriptions],
        serverTime: nowMs()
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
        new SocketError("AUTH_REJECTED", {
          message: auth.reasonCode ?? "Authentication was rejected.",
          functionName: "handleSessionResume"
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
        new SocketError("SESSION_MISSING_ID", {
          functionName: "handleSessionResume"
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
        timestamp: nowMs(),
        payload: { sessionId, reason: "missing_expired_or_user_mismatch", serverTime: nowMs() }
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
      timestamp: nowMs(),
      payload: {
        sessionId: session.sessionId,
        resumed: true,
        expiresInMs: session.expiresAt - nowMs(),
        subscriptions: [...session.subscriptions],
        serverTime: nowMs()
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
      void this.sendPong(connection, session, messageId, envelope, traceId);
    }, this.config.heartbeatAckDelayMs);
  }

  private async sendPong(
    connection: RuntimeConnection,
    session: SessionState,
    messageId: string,
    envelope: Envelope,
    traceId: string
  ): Promise<void> {
    const hintPayloads = await Promise.all(
      this.heartbeatHintProviders.map((provider) => provider.getHeartbeatHints(session))
    );
    this.send(connection, {
      type: "pong",
      sessionId: session.sessionId,
      requestId: messageId,
      messageId: `srv-${randomUUID()}`,
      timestamp: nowMs(),
      payload: {
        serverTime: nowMs(),
        echo: envelope.payload ?? {},
        ...Object.assign({}, ...hintPayloads)
      }
    }, traceId);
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
    const correlationId = envelope.requestId ?? messageId;
    const payload = asRecord(envelope.payload);
    const channel = asOptionalString(payload.channel) ?? envelope.channel;
    if (!channel) {
      this.sendError(
        connection,
        messageId,
        new SocketError("CHANNEL_REQUIRED", {
          message: "subscribe requires a channel.",
          functionName: "handleSubscribe"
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
      timestamp: nowMs(),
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
    const correlationId = envelope.requestId ?? messageId;
    const payload = asRecord(envelope.payload);
    const channel = asOptionalString(payload.channel) ?? envelope.channel;
    if (!channel) {
      this.sendError(
        connection,
        messageId,
        new SocketError("CHANNEL_REQUIRED", {
          message: "unsubscribe requires a channel.",
          functionName: "handleUnsubscribe"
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
      timestamp: nowMs(),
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
    const correlationId = envelope.requestId ?? messageId;
    const payload = asRecord(envelope.payload);
    const channel = envelope.channel ?? asOptionalString(payload.channel);
    if (!channel) {
      this.sendError(
        connection,
        messageId,
        new SocketError("CHANNEL_REQUIRED", {
          message: "publish requires a channel.",
          functionName: "handlePublish"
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
        timestamp: nowMs(),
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
      timestamp: nowMs(),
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
    if (action === "mock.fault.get" || action === "mock.fault.set" || action === "mock.fault.clear") {
      await this.handleMockFaultControl(connection, session, action, payload, correlationId, traceId);
      return;
    }
    if (this.consumeCloseOnNextRequest(connection, action, traceId)) {
      return;
    }
    if (mode === "ack-required") {
      this.send(connection, {
        type: "ack",
        sessionId: session.sessionId,
        requestId: correlationId,
        messageId: `ack-${randomUUID()}`,
        timestamp: nowMs(),
        payload: { accepted: true }
      }, traceId);
    }
    const businessHandler = this.businessHandlers.find((handler) => handler.canHandle(action));
    if (businessHandler) {
      try {
        const result = await businessHandler.handle({
          session,
          action,
          payload,
          resolveTransfer: async (transferId) => {
            const completed = await this.transferStore.peekCompleted(transferId);
            if (!completed) {
              throw new SocketError("TRANSFER_NOT_FOUND", {
                functionName: "handleRequest",
                message: `No completed transfer found for ${transferId}`
              });
            }
            return {
              payload: completed.payload,
              totalSize: completed.state.totalSize,
              checksum: completed.checksum,
              filePaths: completed.filePaths,
              fieldPath: completed.state.fieldPath,
              contentType: completed.state.contentType
            };
          },
          subscribeChannel: async (channel) => {
            await this.sessionStore.addSubscription(session.sessionId, channel);
            this.channelHub.subscribe(channel, connection.socket.id);
          },
          unsubscribeChannel: async (channel) => {
            await this.sessionStore.removeSubscription(session.sessionId, channel);
            this.channelHub.unsubscribe(channel, connection.socket.id);
          }
        });
        this.send(connection, {
          type: "response",
          sessionId: session.sessionId,
          requestId: correlationId,
          messageId: `res-${randomUUID()}`,
          timestamp: nowMs(),
          payload: {
            action,
            mode,
            serverTime: nowMs(),
            contextIsStateless: true,
            data: result.data
          }
        }, traceId);

        for (const hook of result.hooks ?? []) {
          this.broadcastHook(connection, session.sessionId, hook, traceId);
        }
        return;
      } catch (error) {
        this.sendError(
          connection,
          correlationId,
          error instanceof SocketError
            ? error
            : new SocketError("INTERNAL_RUNTIME_ERROR", {
                functionName: "handleRequest",
                message: "Business handler failed unexpectedly.",
                cause: error
              })
        );
        return;
      }
    }

    this.send(connection, {
      type: "response",
      sessionId: session.sessionId,
      requestId: correlationId,
      messageId: `res-${randomUUID()}`,
      timestamp: nowMs(),
      payload: {
        action,
        mode,
        serverTime: nowMs(),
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
    const correlationId = envelope.requestId ?? messageId;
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
        new SocketError("CHUNK_INVALID_PAYLOAD", {
          functionName: "handleChunk"
        })
      );
      return;
    }
    const result = await this.transferStore.acceptChunk(session.sessionId, envelope.type, {
      transferId,
      chunkIndex,
      totalChunks,
      totalSize,
      data,
      checksum: sha256(data),
      fieldPath: asOptionalString(payload.fieldPath),
      contentType: asOptionalString(payload.contentType)
    });
    this.send(connection, {
      type: "chunk.ack",
      sessionId: session.sessionId,
      requestId: correlationId,
      messageId: `chunk-ack-${randomUUID()}`,
      timestamp: nowMs(),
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
    const completed = await this.transferStore.peekCompleted(transferId);
    if (!completed) {
      return;
    }
    this.send(connection, {
      type: "chunk.complete",
      sessionId: session.sessionId,
      requestId: correlationId,
      messageId: `chunk-complete-${randomUUID()}`,
      timestamp: nowMs(),
      payload: {
        transferId,
        totalChunks,
        totalSize,
        checksum: completed.checksum,
        receivedFiles: completed.filePaths,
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
      timestamp: nowMs(),
      payload: { originalType: envelope.type, statelessHandler: true }
    }, traceId);
  }

  private async requireSession(connection: RuntimeConnection, messageId: string): Promise<SessionState | undefined> {
    if (!connection.sessionId) {
      this.sendError(
        connection,
        messageId,
        new SocketError("SESSION_REQUIRED", {
          functionName: "requireSession"
        })
      );
      return undefined;
    }
    const session = await this.sessionStore.touch(connection.sessionId);
    if (!session) {
      this.sendError(
        connection,
        messageId,
        new SocketError("SESSION_EXPIRED", {
          functionName: "requireSession"
        })
      );
      return undefined;
    }
    return session;
  }

  private broadcastHook(origin: RuntimeConnection, sessionId: string, hook: BusinessHook, traceId: string): void {
    if (hook.channel) {
      for (const recipientId of this.channelHub.recipients(hook.channel)) {
        const connection = this.connections.get(recipientId);
        if (!connection) {
          continue;
        }
        this.send(connection, {
          type: "business.hook",
          sessionId: connection.sessionId,
          messageId: `hook-${randomUUID()}`,
          timestamp: nowMs(),
          payload: hook
        }, traceId);
      }
      return;
    }

    for (const connection of this.connections.values()) {
      if (connection.sessionId !== sessionId) {
        continue;
      }
      this.send(connection, {
        type: "business.hook",
        sessionId,
        messageId: `hook-${randomUUID()}`,
        timestamp: nowMs(),
        payload: hook
      }, traceId);
    }
  }

  private send(connection: RuntimeConnection, envelope: Envelope, traceId?: string): void {
    if (!connection.socket.isOpen) {
      return;
    }
    if (this.shouldDropOutboundEnvelope(connection, envelope, traceId)) {
      return;
    }
    const packetized = packetizeEnvelope(envelope, {
      maxPacketBytes: this.config.maxPacketBytes,
      chunkPayloadBytes: this.config.chunkPayloadBytes
    });
    if (!packetized) {
      const fallback = createErrorEnvelope(
        envelope.requestId,
        new SocketError("PACKET_UNSPLITTABLE", {
          message: `Outgoing packet exceeds max ${this.config.maxPacketBytes} bytes and could not be chunked automatically.`,
          functionName: "send"
        })
      );
      connection.socket.send(JSON.stringify(fallback));
      return;
    }
    const sendPackets = () => {
      if (!connection.socket.isOpen) {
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
    };
    const delayMs = this.getMockFaultState(connection.connectionId)?.outboundDelayMs ?? 0;
    if (delayMs <= 0) {
      sendPackets();
      return;
    }
    const timer = setTimeout(sendPackets, delayMs);
    timer.unref?.();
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
      timestamp: nowMs(),
      payload: error.toPayload()
    }, traceId);
    connection.socket.close(4002, error.nameCode);
  }

  private async handleMockFaultControl(
    connection: RuntimeConnection,
    session: SessionState,
    action: string,
    payload: Record<string, unknown>,
    correlationId: string,
    traceId: string
  ): Promise<void> {
    if (action === "mock.fault.clear") {
      this.mockConnectionFaults.delete(connection.connectionId);
      this.send(connection, {
        type: "response",
        sessionId: session.sessionId,
        requestId: correlationId,
        messageId: `res-${randomUUID()}`,
        timestamp: nowMs(),
        payload: {
          action,
          serverTime: nowMs(),
          contextIsStateless: true,
          data: this.toMockFaultSnapshot(connection.connectionId)
        }
      }, traceId);
      return;
    }

    if (action === "mock.fault.set") {
      const profile = asRecord(payload.profile);
      const current = this.toMockFaultSnapshot(connection.connectionId);
      const nextState = this.normalizeMockFaultProfile({
        outboundDelayMs: current.outboundDelayMs,
        dropNextPongCount: current.dropNextPongCount,
        dropNextTailHookCount: current.dropNextTailHookCount,
        closeOnNextRequest: current.closeOnNextRequest,
        ...profile
      });
      this.mockConnectionFaults.set(connection.connectionId, nextState);
    }

    this.send(connection, {
      type: "response",
      sessionId: session.sessionId,
      requestId: correlationId,
      messageId: `res-${randomUUID()}`,
      timestamp: nowMs(),
      payload: {
        action,
        serverTime: nowMs(),
        contextIsStateless: true,
        data: this.toMockFaultSnapshot(connection.connectionId)
      }
    }, traceId);
  }

  private consumeCloseOnNextRequest(connection: RuntimeConnection, action: string, traceId: string): boolean {
    const state = this.getMockFaultState(connection.connectionId);
    if (!state?.closeOnNextRequest) {
      return false;
    }
    const closePlan = state.closeOnNextRequest;
    state.closeOnNextRequest = undefined;
    this.logger.log(
      createLogEvent("mock-server", "decision", "fault.close_on_next_request", {
        connectionId: connection.connectionId,
        sessionId: connection.sessionId,
        traceId,
        details: {
          action,
          code: closePlan.code ?? 4013,
          reason: closePlan.reason ?? "mock_fault_close_on_next_request"
        }
      })
    );
    connection.socket.close(closePlan.code ?? 4013, closePlan.reason ?? "mock_fault_close_on_next_request");
    return true;
  }

  private shouldDropOutboundEnvelope(connection: RuntimeConnection, envelope: Envelope, traceId?: string): boolean {
    const state = this.getMockFaultState(connection.connectionId);
    if (!state) {
      return false;
    }
    if (envelope.type === "pong" && state.dropNextPongCount > 0) {
      state.dropNextPongCount -= 1;
      this.logger.log(
        createLogEvent("mock-server", "decision", "fault.drop_pong", {
          connectionId: connection.connectionId,
          sessionId: connection.sessionId,
          requestId: envelope.requestId,
          messageId: envelope.messageId,
          traceId
        })
      );
      return true;
    }
    if (
      envelope.type === "business.hook" &&
      asOptionalString(asRecord(envelope.payload).hook) === "chat.tail.updated" &&
      state.dropNextTailHookCount > 0
    ) {
      state.dropNextTailHookCount -= 1;
      this.logger.log(
        createLogEvent("mock-server", "decision", "fault.drop_tail_hook", {
          connectionId: connection.connectionId,
          sessionId: connection.sessionId,
          requestId: envelope.requestId,
          messageId: envelope.messageId,
          traceId
        })
      );
      return true;
    }
    return false;
  }

  private getMockFaultState(connectionId: string): RuntimeMockFaultState | undefined {
    return this.mockConnectionFaults.get(connectionId);
  }

  private normalizeMockFaultProfile(profile: Record<string, unknown>): RuntimeMockFaultState {
    const closeOnNextRequestRecord = asRecord(profile.closeOnNextRequest);
    return {
      outboundDelayMs: Math.max(0, asNumber(profile.outboundDelayMs) ?? 0),
      dropNextPongCount: Math.max(0, asNumber(profile.dropNextPongCount) ?? 0),
      dropNextTailHookCount: Math.max(0, asNumber(profile.dropNextTailHookCount) ?? 0),
      closeOnNextRequest: closeOnNextRequestRecord
        ? {
            code: asNumber(closeOnNextRequestRecord.code),
            reason: asOptionalString(closeOnNextRequestRecord.reason)
          }
        : undefined
    };
  }

  private toMockFaultSnapshot(connectionId: string): MockFaultSnapshot {
    const state = this.getMockFaultState(connectionId);
    return {
      connectionId,
      outboundDelayMs: state?.outboundDelayMs ?? 0,
      dropNextPongCount: state?.dropNextPongCount ?? 0,
      dropNextTailHookCount: state?.dropNextTailHookCount ?? 0,
      closeOnNextRequest: state?.closeOnNextRequest
    };
  }
}

function createErrorEnvelope(requestId: string | undefined, error: SocketError): Envelope {
  return {
    type: "error",
    requestId,
    messageId: `err-${randomUUID()}`,
    timestamp: nowMs(),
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
