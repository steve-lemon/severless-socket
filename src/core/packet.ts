import { createHash, randomUUID } from "node:crypto";

import type { Envelope } from "./types.js";
import { nowMs } from "./time.js";

const CHUNKABLE_PATHS = [
  ["data"],
  ["echoed"],
  ["preview"],
  ["echo"],
  ["data", "text"],
  ["echoed", "text"],
  ["data", "content"],
  ["echoed", "content"],
  ["data", "thumbnail", "data"],
  ["echoed", "thumbnail", "data"]
] as const;

export function rawToText(raw: string | Buffer | Uint8Array | ArrayBuffer | Buffer[]): string {
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    return Buffer.concat(raw).toString("utf8");
  }
  if (raw instanceof ArrayBuffer) {
    return Buffer.from(new Uint8Array(raw)).toString("utf8");
  }
  return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("utf8");
}

export function parseEnvelopeText(text: string): Envelope | undefined {
  try {
    return JSON.parse(text) as Envelope;
  } catch {
    return undefined;
  }
}

export function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function splitByBytes(value: string, maxBytes: number): string[] {
  if (byteLength(value) <= maxBytes) {
    return [value];
  }

  const chunks: string[] = [];
  let current = "";
  for (const char of value) {
    const candidate = current + char;
    if (current && byteLength(candidate) > maxBytes) {
      chunks.push(current);
      current = char;
      continue;
    }
    current = candidate;
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

export function packetizeEnvelope(
  envelope: Envelope,
  options: { maxPacketBytes: number; chunkPayloadBytes: number }
): Envelope[] | undefined {
  const serialized = JSON.stringify(envelope);
  if (byteLength(serialized) <= options.maxPacketBytes) {
    return [envelope];
  }

  const payload = asRecord(envelope.payload);
  for (const path of CHUNKABLE_PATHS) {
    const target = getStringAtPath(payload, path);
    if (!target) {
      continue;
    }

    const chunks = splitByBytes(target.value, options.chunkPayloadBytes);
    if (chunks.length <= 1) {
      continue;
    }

    const transferId = `auto-${randomUUID()}`;
    const sharedMeta = {
      transferId,
      totalChunks: chunks.length,
      totalSize: byteLength(target.value),
      fieldPath: path.join("."),
      originalType: envelope.type
    };

    const chunkEnvelopes = chunks.map((chunk, index) => ({
      type: `${envelope.type}.chunk`,
      sessionId: envelope.sessionId,
      requestId: envelope.requestId,
      channel: envelope.channel,
      messageId: `${envelope.messageId ?? envelope.type}-chunk-${index}`,
      timestamp: nowMs(),
      payload: {
        ...cloneWithReplacedPath(payload, path, chunk),
        chunkIndex: index,
        chunkData: chunk
      },
      meta: {
        ...envelope.meta,
        ...sharedMeta
      }
    }));

    const completeEnvelope: Envelope = {
      type: `${envelope.type}.complete`,
      sessionId: envelope.sessionId,
      requestId: envelope.requestId,
      channel: envelope.channel,
      messageId: `${envelope.messageId ?? envelope.type}-complete`,
      timestamp: nowMs(),
      payload: {
        fieldPath: path.join("."),
        totalChunks: chunks.length,
        totalSize: byteLength(target.value),
        checksum: sha256(target.value)
      },
      meta: {
        ...envelope.meta,
        ...sharedMeta
      }
    };

    return [...chunkEnvelopes, completeEnvelope];
  }

  return undefined;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function getStringAtPath(
  record: Record<string, unknown>,
  path: readonly string[]
): { value: string } | undefined {
  let current: unknown = record;
  for (const segment of path) {
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }

  return typeof current === "string" ? { value: current } : undefined;
}

function cloneWithReplacedPath(
  record: Record<string, unknown>,
  path: readonly string[],
  replacement: string
): Record<string, unknown> {
  const clone = structuredClone(record);
  let cursor: Record<string, unknown> = clone;

  for (let index = 0; index < path.length - 1; index += 1) {
    const segment = path[index];
    const next = cursor[segment];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      cursor[segment] = {};
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }

  cursor[path[path.length - 1]] = replacement;
  return clone;
}
