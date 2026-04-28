import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

import { WebSocketServer, type WebSocket } from "ws";
import {
  ConsoleStructuredLogger,
  DEFAULT_CONFIG,
  ServerRuntime,
  type SocketAdapter
} from "serverless-socket/server";

class ExampleSocketAdapter implements SocketAdapter {
  constructor(
    readonly id: string,
    private readonly socket: WebSocket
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
const ws = new WebSocketServer({ noServer: true });

server.on("upgrade", (request, socket, head) => {
  ws.handleUpgrade(request, socket, head, (websocket) => {
    ws.emit("connection", websocket);
  });
});

ws.on("connection", (socket) => {
  const adapter = new ExampleSocketAdapter(randomUUID(), socket);
  runtime.openConnection(adapter);

  socket.on("message", (raw) => {
    void runtime.handleIncoming(adapter.id, raw as string | Buffer | Uint8Array | ArrayBuffer | Buffer[]);
  });
});

server.listen(DEFAULT_CONFIG.port, DEFAULT_CONFIG.host);
