import type { ComparableLogEvent } from "./types.js";

export interface StructuredLogger {
  log(event: ComparableLogEvent): void;
}

export class ConsoleStructuredLogger implements StructuredLogger {
  log(event: ComparableLogEvent): void {
    console.log(JSON.stringify(event));
  }
}

export function createLogEvent(
  source: string,
  phase: ComparableLogEvent["phase"],
  event: string,
  attributes: Omit<ComparableLogEvent, "schema" | "source" | "phase" | "event" | "at"> = {}
): ComparableLogEvent {
  return {
    schema: "serverless-socket-log/v1",
    source,
    phase,
    event,
    at: new Date().toISOString(),
    ...attributes
  };
}

export interface NormalizedComparableLogEvent {
  source: string;
  phase: ComparableLogEvent["phase"];
  event: string;
  connectionId?: string;
  sessionId?: string;
  requestId?: string;
  messageId?: string;
  details?: Record<string, unknown>;
}

export function normalizeLogEvent(event: ComparableLogEvent): NormalizedComparableLogEvent {
  return {
    source: event.source,
    phase: event.phase,
    event: event.event,
    connectionId: event.connectionId ? "<connection>" : undefined,
    sessionId: event.sessionId ? "<session>" : undefined,
    requestId: event.requestId ?? undefined,
    messageId: event.messageId ? "<message>" : undefined,
    details: normalizeDetails(event.details)
  };
}

export function compareComparableLogStreams(left: ComparableLogEvent[], right: ComparableLogEvent[]): {
  matches: boolean;
  leftNormalized: NormalizedComparableLogEvent[];
  rightNormalized: NormalizedComparableLogEvent[];
} {
  const leftNormalized = left.map(normalizeLogEvent);
  const rightNormalized = right.map(normalizeLogEvent);

  return {
    matches: JSON.stringify(leftNormalized) === JSON.stringify(rightNormalized),
    leftNormalized,
    rightNormalized
  };
}

function normalizeDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!details) {
    return undefined;
  }

  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    normalized[key] = normalizeDetailValue(key, value);
  }
  return normalized;
}

function normalizeDetailValue(key: string, value: unknown): unknown {
  if (typeof value === "string" && /(Id|id)$/.test(key)) {
    return `<${key}>`;
  }
  return value;
}
