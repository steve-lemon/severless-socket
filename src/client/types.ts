import type { Profile } from "../domain/profile.js";

export interface SessionReferenceStore {
  getSessionId(): Promise<string | undefined>;
  setSessionId(sessionId: string): Promise<void>;
  clearSessionId(): Promise<void>;
}

export interface HookEvent<TData = unknown> {
  hook: string;
  key: string;
  data: TData;
}

export interface SessionLayerOptions {
  url: string;
  authToken: string;
  clientKind?: "browser" | "node" | "unknown";
  requestTimeoutMs?: number;
  reconnect?: boolean;
  sessionStore?: SessionReferenceStore;
  webSocketFactory?: (url: string) => WebSocketLike;
}

export interface WebSocketLike {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string | ArrayBuffer | Uint8Array }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: Event | Error) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SessionSnapshot {
  connectionId?: string;
  sessionId?: string;
  connected: boolean;
}

export interface ProfileService {
  getProfile(id: string): Promise<Profile>;
  setProfile(id: string, updates?: Partial<Profile>): Promise<Profile>;
  onHook(listener: (hook: HookEvent<Profile>) => void): () => void;
}
