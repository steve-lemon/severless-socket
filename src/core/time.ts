let serverOffsetMs = 0;

export function nowMs(): number {
  return Date.now() + serverOffsetMs;
}

export function nowDate(): Date {
  return new Date(nowMs());
}

export function nowIso(): string {
  return nowDate().toISOString();
}

export function setServerTimeOffsetMs(offsetMs: number): void {
  serverOffsetMs = offsetMs;
}

export function syncServerTime(serverEpochMs: number): void {
  serverOffsetMs = serverEpochMs - Date.now();
}

export function getServerTimeOffsetMs(): number {
  return serverOffsetMs;
}
