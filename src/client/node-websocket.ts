import WebSocket from "ws";

import type { WebSocketLike } from "./types.js";

export function createNodeWebSocketFactory(): (url: string) => WebSocketLike {
  return (url: string) => new WebSocket(url) as unknown as WebSocketLike;
}
