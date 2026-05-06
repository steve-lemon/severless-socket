/**
 * Public package entry.
 *
 * Keep this surface browser-friendly: Node-only helpers live under
 * `serverless-socket/node`, and server adapter primitives live under
 * `serverless-socket/server`.
 */
export { ProfileServiceClient } from "./client/profile-client.js";
export {
  createDefaultWebSocketFactory,
  createRequestId,
  decodeSocketData
} from "./client/runtime.js";
export { SessionClientLayer } from "./client/session-layer.js";
export { MockFaultClient } from "./client/mock-faults.js";
export type {
  ClientDiagnosticLog,
  ClientLogLevel,
  ChunkUploadOptions,
  ControlMessage,
  HookEvent,
  InvokeOptions,
  ProfileService,
  SessionLayerOptions,
  SessionMetric,
  SessionMonitorEvent,
  SessionReferenceStore,
  SessionSnapshot,
  WebSocketLike
} from "./client/types.js";
export type { MockFaultClosePlan, MockFaultProfile, MockFaultSnapshot } from "./client/mock-faults.js";
export { SOCKET_ERROR_CODE_TABLE } from "./core/error-codes.js";
export type { SocketErrorCode, SocketErrorCodeSpec } from "./core/error-codes.js";
export {
  formatSocketErrorMessage,
  getSocketErrorSpec,
  SocketError
} from "./core/errors.js";
export type { SocketErrorOptions, SocketErrorPayload } from "./core/errors.js";
export {
  getServerTimeOffsetMs,
  nowDate,
  nowIso,
  nowMs,
  setServerTimeOffsetMs,
  syncServerTime
} from "./core/time.js";
export type { ChatItemState, ChatMessage, ChatRoom } from "./domain/chat.js";
export type { Profile, ProfileThumbnail } from "./domain/profile.js";
