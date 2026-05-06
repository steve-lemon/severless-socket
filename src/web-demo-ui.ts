import type { ChatSyncItem } from "./client-v2/types.js";
import { nowMs } from "./core/time.js";

export type DemoTone = "info" | "ok" | "warn" | "error";
export type DemoHeartbeatState = "waiting" | "stopped" | "heartbeat.sent" | "heartbeat.timeout";
export type DemoTrafficSeries =
  | "queueDepth"
  | "activeSyncs"
  | "pendingOutboundMessages"
  | "roomsNeedingSync"
  | "latencyMs";

export interface DemoHeartbeatView {
  at: number;
  label: string;
  detail: string;
  tone: DemoTone;
}

export interface DemoTrafficPoint {
  at: number;
  label: string;
  tone: DemoTone;
  queueDepth: number;
  activeSyncs: number;
  pendingOutboundMessages: number;
  roomsNeedingSync: number;
  latencyMs: number;
  heartbeatCount: number;
  eventCount: number;
}

export interface DemoTrafficPointInput {
  at?: number;
  label: string;
  tone?: DemoTone;
  queueDepth?: number;
  activeSyncs?: number;
  pendingOutboundMessages?: number;
  roomsNeedingSync?: number;
  latencyMs?: number;
  heartbeatCount?: number;
  eventCount?: number;
}

export interface DemoTrafficSummary {
  latest?: DemoTrafficPoint;
  sampleCount: number;
  windowMs: number;
  maxQueueDepth: number;
  maxActiveSyncs: number;
  maxPendingOutboundMessages: number;
  maxRoomsNeedingSync: number;
  maxLatencyMs: number;
  totalHeartbeats: number;
  totalEvents: number;
}

export interface DemoTrafficTransitionMarker {
  at: number;
  label: string;
  tone: "connected" | "disconnected";
}

export interface DemoTrafficTransitionLayout {
  x: number;
  label: string;
  tone: "connected" | "disconnected";
}

export function isDemoHeartbeatEvent(type: string): type is Extract<DemoHeartbeatState, `heartbeat.${string}`> {
  return type === "heartbeat.sent" || type === "heartbeat.timeout";
}

export function createDemoHeartbeatView(
  state: DemoHeartbeatState = "waiting",
  at: number = nowMs()
): DemoHeartbeatView {
  if (state === "heartbeat.sent") {
    return {
      at,
      label: "sent",
      detail: "최근 heartbeat 전송 완료",
      tone: "ok"
    };
  }

  if (state === "heartbeat.timeout") {
    return {
      at,
      label: "timeout",
      detail: "pong 응답 지연으로 연결 복구가 필요합니다",
      tone: "error"
    };
  }

  if (state === "stopped") {
    return {
      at,
      label: "stopped",
      detail: "클라이언트가 정지되었습니다",
      tone: "warn"
    };
  }

  return {
    at,
    label: "waiting",
    detail: "첫 heartbeat를 기다리는 중",
    tone: "info"
  };
}

export function latestFirstChatItems(items: ChatSyncItem[], limit: number = 8): ChatSyncItem[] {
  return [...items]
    .sort((left, right) => {
      const rightOrder = right.serverSeq > 0 ? right.serverSeq : Number.MAX_SAFE_INTEGER;
      const leftOrder = left.serverSeq > 0 ? left.serverSeq : Number.MAX_SAFE_INTEGER;
      if (rightOrder !== leftOrder) {
        return rightOrder - leftOrder;
      }
      return right.createdAt - left.createdAt;
    })
    .slice(0, limit);
}

export function createDemoTrafficPoint(input: DemoTrafficPointInput): DemoTrafficPoint {
  return {
    at: input.at ?? nowMs(),
    label: input.label,
    tone: input.tone ?? "info",
    queueDepth: nonNegative(input.queueDepth),
    activeSyncs: nonNegative(input.activeSyncs),
    pendingOutboundMessages: nonNegative(input.pendingOutboundMessages),
    roomsNeedingSync: nonNegative(input.roomsNeedingSync),
    latencyMs: nonNegative(input.latencyMs),
    heartbeatCount: nonNegative(input.heartbeatCount),
    eventCount: nonNegative(input.eventCount)
  };
}

export function appendDemoTrafficPoint(
  points: DemoTrafficPoint[],
  point: DemoTrafficPoint,
  limit: number = 80
): DemoTrafficPoint[] {
  return [...points, point].slice(-Math.max(1, limit));
}

export function summarizeDemoTraffic(points: DemoTrafficPoint[]): DemoTrafficSummary {
  const latest = points.at(-1);
  const first = points[0];
  return {
    latest,
    sampleCount: points.length,
    windowMs: latest && first ? Math.max(0, latest.at - first.at) : 0,
    maxQueueDepth: maxSeries(points, "queueDepth"),
    maxActiveSyncs: maxSeries(points, "activeSyncs"),
    maxPendingOutboundMessages: maxSeries(points, "pendingOutboundMessages"),
    maxRoomsNeedingSync: maxSeries(points, "roomsNeedingSync"),
    maxLatencyMs: maxSeries(points, "latencyMs"),
    totalHeartbeats: points.reduce((sum, point) => sum + point.heartbeatCount, 0),
    totalEvents: points.reduce((sum, point) => sum + point.eventCount, 0)
  };
}

export function buildDemoTrafficPolyline(
  points: DemoTrafficPoint[],
  series: DemoTrafficSeries,
  width: number = 320,
  height: number = 96,
  padding: number = 10
): string {
  if (points.length === 0) {
    return "";
  }

  const firstAt = points[0]?.at ?? 0;
  const lastAt = points.at(-1)?.at ?? firstAt;
  const windowMs = Math.max(1, lastAt - firstAt);
  const maxValue = Math.max(1, maxSeries(points, series));
  const graphWidth = Math.max(1, width - padding * 2);
  const graphHeight = Math.max(1, height - padding * 2);

  return points
    .map((point) => {
      const x = padding + ((point.at - firstAt) / windowMs) * graphWidth;
      const y = height - padding - (point[series] / maxValue) * graphHeight;
      return `${roundChartPoint(x)},${roundChartPoint(y)}`;
    })
    .join(" ");
}

export function appendDemoTrafficTransitionMarker(
  markers: DemoTrafficTransitionMarker[],
  marker: DemoTrafficTransitionMarker,
  limit: number = 80
): DemoTrafficTransitionMarker[] {
  return [...markers, marker].slice(-Math.max(1, limit));
}

export function buildDemoTrafficTransitionLayouts(
  markers: DemoTrafficTransitionMarker[],
  points: DemoTrafficPoint[],
  width: number = 320,
  _height: number = 96,
  padding: number = 10
): DemoTrafficTransitionLayout[] {
  if (points.length === 0 || markers.length === 0) {
    return [];
  }

  const firstAt = points[0]?.at ?? 0;
  const lastAt = points.at(-1)?.at ?? firstAt;
  const windowMs = Math.max(1, lastAt - firstAt);
  const graphWidth = Math.max(1, width - padding * 2);

  return markers
    .filter((marker) => marker.at >= firstAt && marker.at <= lastAt)
    .map((marker) => ({
      ...marker,
      x: roundChartPoint(padding + ((marker.at - firstAt) / windowMs) * graphWidth)
    }));
}

function maxSeries(points: DemoTrafficPoint[], series: DemoTrafficSeries): number {
  return points.reduce((max, point) => Math.max(max, point[series]), 0);
}

function nonNegative(value: number | undefined): number {
  return Math.max(0, value ?? 0);
}

function roundChartPoint(value: number): number {
  return Math.round(value * 10) / 10;
}
