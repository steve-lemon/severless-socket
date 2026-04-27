export type SocketErrorCode =
  | "CONNECTION_TIMEOUT"
  | "HANDSHAKE_PREPARE_FAILED"
  | "HANDSHAKE_TIMEOUT"
  | "CONNECTION_CLOSED"
  | "WEBSOCKET_ERROR"
  | "PONG_TIMEOUT"
  | "CLIENT_DISCONNECTED"
  | "SOCKET_NOT_CONNECTED"
  | "REQUEST_TIMEOUT"
  | "WEBSOCKET_UNAVAILABLE"
  | "PACKET_TOO_LARGE"
  | "PROTOCOL_INVALID_JSON"
  | "AUTH_REJECTED"
  | "SESSION_MISSING_ID"
  | "CHANNEL_REQUIRED"
  | "CHUNK_INVALID_PAYLOAD"
  | "TRANSFER_NOT_FOUND"
  | "TRANSFER_INCOMPLETE"
  | "SESSION_REQUIRED"
  | "SESSION_EXPIRED"
  | "PACKET_UNSPLITTABLE"
  | "INTERNAL_RUNTIME_ERROR";

export interface SocketErrorCodeSpec {
  statusCode: number;
  nameCode: SocketErrorCode;
  retryable: boolean;
  defaultMessage: string;
  requiredAction: string;
}

export const SOCKET_ERROR_CODE_TABLE: Record<SocketErrorCode, SocketErrorCodeSpec> = {
  CONNECTION_TIMEOUT: {
    statusCode: 408,
    nameCode: "CONNECTION_TIMEOUT",
    retryable: true,
    defaultMessage: "WebSocket connection did not open before the timeout.",
    requiredAction: "Create a new connection and retry according to reconnect policy."
  },
  HANDSHAKE_PREPARE_FAILED: {
    statusCode: 400,
    nameCode: "HANDSHAKE_PREPARE_FAILED",
    retryable: false,
    defaultMessage: "Failed to prepare session handshake.",
    requiredAction: "Inspect client request construction and do not auto-retry."
  },
  HANDSHAKE_TIMEOUT: {
    statusCode: 408,
    nameCode: "HANDSHAKE_TIMEOUT",
    retryable: true,
    defaultMessage: "Session handshake did not complete before the timeout.",
    requiredAction: "Create a new connection and retry session recovery if policy allows."
  },
  CONNECTION_CLOSED: {
    statusCode: 409,
    nameCode: "CONNECTION_CLOSED",
    retryable: true,
    defaultMessage: "Connection closed before session handshake completed.",
    requiredAction: "Create a new connection instance and retry session recovery if policy allows."
  },
  WEBSOCKET_ERROR: {
    statusCode: 400,
    nameCode: "WEBSOCKET_ERROR",
    retryable: true,
    defaultMessage: "WebSocket error occurred.",
    requiredAction: "Inspect network state and retry with a new connection if policy allows."
  },
  PONG_TIMEOUT: {
    statusCode: 408,
    nameCode: "PONG_TIMEOUT",
    retryable: true,
    defaultMessage: "Heartbeat acknowledgement was not received before the timeout.",
    requiredAction: "Close the stale connection and recover with a new connection if policy allows."
  },
  CLIENT_DISCONNECTED: {
    statusCode: 409,
    nameCode: "CLIENT_DISCONNECTED",
    retryable: false,
    defaultMessage: "Client disconnected.",
    requiredAction: "Stop pending work and require an explicit reconnect."
  },
  SOCKET_NOT_CONNECTED: {
    statusCode: 409,
    nameCode: "SOCKET_NOT_CONNECTED",
    retryable: true,
    defaultMessage: "Socket is not connected.",
    requiredAction: "Establish a new connection and session before retrying."
  },
  REQUEST_TIMEOUT: {
    statusCode: 408,
    nameCode: "REQUEST_TIMEOUT",
    retryable: true,
    defaultMessage: "Request timed out.",
    requiredAction: "Apply retry policy or surface timeout to the caller."
  },
  WEBSOCKET_UNAVAILABLE: {
    statusCode: 500,
    nameCode: "WEBSOCKET_UNAVAILABLE",
    retryable: false,
    defaultMessage: "Global WebSocket constructor is unavailable in this runtime.",
    requiredAction: "Provide a runtime-specific WebSocket adapter or use a compatible environment."
  },
  PACKET_TOO_LARGE: {
    statusCode: 413,
    nameCode: "PACKET_TOO_LARGE",
    retryable: false,
    defaultMessage: "Packet exceeds configured size limit.",
    requiredAction: "Reduce payload size or use chunk transfer."
  },
  PROTOCOL_INVALID_JSON: {
    statusCode: 400,
    nameCode: "PROTOCOL_INVALID_JSON",
    retryable: false,
    defaultMessage: "Message must be valid JSON.",
    requiredAction: "Fix client/server serialization bug before retrying."
  },
  AUTH_REJECTED: {
    statusCode: 401,
    nameCode: "AUTH_REJECTED",
    retryable: false,
    defaultMessage: "Authentication was rejected.",
    requiredAction: "Refresh credentials or require re-login."
  },
  SESSION_MISSING_ID: {
    statusCode: 400,
    nameCode: "SESSION_MISSING_ID",
    retryable: false,
    defaultMessage: "session.resume requires a sessionId.",
    requiredAction: "Provide a valid session identifier or start a new session."
  },
  CHANNEL_REQUIRED: {
    statusCode: 400,
    nameCode: "CHANNEL_REQUIRED",
    retryable: false,
    defaultMessage: "Channel is required.",
    requiredAction: "Provide the missing channel field and retry."
  },
  CHUNK_INVALID_PAYLOAD: {
    statusCode: 422,
    nameCode: "CHUNK_INVALID_PAYLOAD",
    retryable: false,
    defaultMessage: "chunk.send payload is incomplete.",
    requiredAction: "Rebuild chunk metadata before retrying."
  },
  TRANSFER_NOT_FOUND: {
    statusCode: 404,
    nameCode: "TRANSFER_NOT_FOUND",
    retryable: false,
    defaultMessage: "Requested chunk transfer was not found.",
    requiredAction: "Restart the upload and send the finalize request again."
  },
  TRANSFER_INCOMPLETE: {
    statusCode: 409,
    nameCode: "TRANSFER_INCOMPLETE",
    retryable: true,
    defaultMessage: "Chunk transfer is not complete yet.",
    requiredAction: "Wait for all chunk acknowledgements before finalizing."
  },
  SESSION_REQUIRED: {
    statusCode: 401,
    nameCode: "SESSION_REQUIRED",
    retryable: true,
    defaultMessage: "Initialize or resume a session first.",
    requiredAction: "Create or resume a session, then retry."
  },
  SESSION_EXPIRED: {
    statusCode: 410,
    nameCode: "SESSION_EXPIRED",
    retryable: true,
    defaultMessage: "Session is missing or expired.",
    requiredAction: "Discard the old session and establish a new one or fail fast."
  },
  PACKET_UNSPLITTABLE: {
    statusCode: 413,
    nameCode: "PACKET_UNSPLITTABLE",
    retryable: false,
    defaultMessage: "Outgoing packet exceeds max size and could not be chunked automatically.",
    requiredAction: "Refactor payload shape or add explicit chunk support."
  },
  INTERNAL_RUNTIME_ERROR: {
    statusCode: 500,
    nameCode: "INTERNAL_RUNTIME_ERROR",
    retryable: false,
    defaultMessage: "Unexpected runtime failure.",
    requiredAction: "Inspect server/client logs and fix the underlying bug."
  }
};
