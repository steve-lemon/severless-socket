#!/usr/bin/env node

import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

import { WebSocketServer, type RawData, type WebSocket } from "ws";

import { DEFAULT_CONFIG } from "./core/config.js";
import { ConsoleStructuredLogger, createLogEvent } from "./core/logger.js";
import { ServerRuntime } from "./core/runtime.js";
import type { SocketAdapter } from "./core/types.js";

class WsSocketAdapter implements SocketAdapter {
  readonly id = randomUUID();

  constructor(
    private readonly socket: WebSocket,
    readonly remoteAddress?: string
  ) {}

  get isOpen(): boolean {
    return this.socket.readyState === this.socket.OPEN;
  }

  send(payload: string): void {
    this.socket.send(payload);
  }

  close(code: number, reason: string): void {
    this.socket.close(code, reason);
  }
}

const logger = new ConsoleStructuredLogger();
const runtime = new ServerRuntime(DEFAULT_CONFIG, { logger });
const server = createServer();
const wsServer = new WebSocketServer({ noServer: true });

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (url.pathname !== DEFAULT_CONFIG.path) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }

  wsServer.handleUpgrade(request, socket, head, (websocket) => {
    wsServer.emit("connection", websocket, request);
  });
});

wsServer.on("connection", (socket, request) => {
  const adapter = new WsSocketAdapter(socket, request.socket.remoteAddress);
  runtime.openConnection(adapter);

  socket.on("message", (data: RawData) => {
    void runtime.handleIncoming(adapter.id, data as string | Buffer | Uint8Array | ArrayBuffer | Buffer[]);
  });

  socket.on("close", (code, reasonBuffer) => {
    runtime.closeConnection(adapter.id, code, reasonBuffer.toString());
  });

  socket.on("error", (error) => {
    logger.log(
      createLogEvent("mock-server", "error", "connection.error", {
        connectionId: adapter.id,
        details: { message: error.message }
      })
    );
  });
});

setInterval(() => {
  void runtime.tick();
}, DEFAULT_CONFIG.cleanupIntervalMs).unref();

server.listen(DEFAULT_CONFIG.port, DEFAULT_CONFIG.host, () => {
  logger.log(
    createLogEvent("mock-server", "lifecycle", "mock-server.started", {
      details: {
        url: `ws://${DEFAULT_CONFIG.host}:${DEFAULT_CONFIG.port}${DEFAULT_CONFIG.path}`,
        idleTimeoutMs: DEFAULT_CONFIG.idleTimeoutMs,
        sessionLifetimeMs: DEFAULT_CONFIG.sessionLifetimeMs,
        maxPacketBytes: DEFAULT_CONFIG.maxPacketBytes,
        chunkPayloadBytes: DEFAULT_CONFIG.chunkPayloadBytes
      }
    })
  );
});
