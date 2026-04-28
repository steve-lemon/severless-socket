import type { ChatSyncItem } from "./client-v2/types.js";
import { nowMs } from "./core/time.js";

export type DemoHeartbeatState = "waiting" | "stopped" | "heartbeat.sent" | "heartbeat.timeout";

export interface DemoHeartbeatView {
  at: number;
  label: string;
  detail: string;
  tone: "info" | "ok" | "warn" | "error";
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
