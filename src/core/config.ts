import type { ServerConfig } from "./types.js";

export const DEFAULT_CONFIG: ServerConfig = {
  port: Number(process.env.MOCK_SERVER_PORT ?? "8787"),
  host: process.env.MOCK_SERVER_HOST ?? "127.0.0.1",
  path: process.env.MOCK_SERVER_PATH ?? "/ws",
  idleTimeoutMs: Number(process.env.MOCK_IDLE_TIMEOUT_MS ?? String(5 * 60_000)),
  sessionLifetimeMs: Number(process.env.MOCK_SESSION_LIFETIME_MS ?? String(2 * 60 * 60_000)),
  heartbeatAckDelayMs: Number(process.env.MOCK_HEARTBEAT_ACK_DELAY_MS ?? "50"),
  cleanupIntervalMs: Number(process.env.MOCK_CLEANUP_INTERVAL_MS ?? "30000"),
  maxPacketBytes: Number(process.env.MOCK_MAX_PACKET_BYTES ?? "4096"),
  chunkPayloadBytes: Number(process.env.MOCK_CHUNK_PAYLOAD_BYTES ?? "3072")
};
