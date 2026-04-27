import { SocketError } from "../core/errors.js";
import { nowMs } from "../core/time.js";
import type { WebSocketLike } from "./types.js";

export function createRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }

  return `req-${nowMs()}-${Math.random().toString(16).slice(2)}`;
}

export function createDefaultWebSocketFactory(): (url: string) => WebSocketLike {
  return (url: string) => {
    const WebSocketCtor = globalThis.WebSocket;
    if (!WebSocketCtor) {
      throw new SocketError("WEBSOCKET_UNAVAILABLE", {
        functionName: "createDefaultWebSocketFactory"
      });
    }

    return new WebSocketCtor(url) as unknown as WebSocketLike;
  };
}

export function decodeSocketData(raw: string | ArrayBuffer | Uint8Array): string {
  if (typeof raw === "string") {
    return raw;
  }

  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  return new TextDecoder("utf-8").decode(bytes);
}
