/**
 * Server-side adapter surface.
 *
 * Real server implementations should reuse these primitives and provide only
 * the transport/storage adapters that differ from the local mock server.
 */
export { StaticTokenAuthenticator } from "../core/auth.js";
export { DEFAULT_CONFIG } from "../core/config.js";
export { ServerRuntime } from "../core/runtime.js";
export { ChannelHub, SessionStore } from "../core/runtime.js";
export {
  ChatRoomStorageSupport,
  InMemoryNoSqlStorage,
  ProfileStorageSupport,
  SessionStorageSupport,
  StorageNotFoundError
} from "../core/storage.js";
export type {
  ChatRoomRecord,
  Model,
  ProfileRecord,
  SessionRecord,
  StorageSupportable
} from "../core/storage.js";
export {
  compareComparableLogStreams,
  ConsoleStructuredLogger,
  createLogEvent,
  normalizeLogEvent
} from "../core/logger.js";
export type { NormalizedComparableLogEvent, StructuredLogger } from "../core/logger.js";
export type {
  Authenticator,
  AuthContext,
  AuthResult,
  ComparableLogEvent,
  Envelope,
  ServerConfig,
  SocketAdapter
} from "../core/types.js";
