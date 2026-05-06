import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { ChatSyncItem } from "./client-v2/types.js";
import {
  appendDemoTrafficPoint,
  appendDemoTrafficTransitionMarker,
  buildDemoTrafficTransitionLayouts,
  buildDemoTrafficPolyline,
  createDemoHeartbeatView,
  createDemoTrafficPoint,
  isDemoHeartbeatEvent,
  latestFirstChatItems,
  summarizeDemoTraffic
} from "./web-demo-ui.js";

test("react multi-client demo is wired to the socket layers and documented", async () => {
  const [appSource, docsSource, packageSource] = await Promise.all([
    readFile("web/src/App.tsx", "utf8"),
    readFile("docs/react-multi-client-demo.md", "utf8"),
    readFile("package.json", "utf8")
  ]);
  const packageJson = JSON.parse(packageSource) as {
    scripts: Record<string, string>;
  };

  assert.match(appSource, /new SessionClientLayer/);
  assert.match(appSource, /new ChatSyncClientV2/);
  assert.match(appSource, /onMonitorUpdate/);
  assert.match(appSource, /createDemoHeartbeatView/);
  assert.match(appSource, /isDemoHeartbeatEvent/);
  assert.match(appSource, /latestFirstChatItems/);
  assert.match(appSource, /TrafficTimeline/);
  assert.match(appSource, /buildDemoTrafficPolyline/);
  assert.match(appSource, /buildDemoTrafficTransitionLayouts/);
  assert.match(appSource, /appendDemoTrafficTransitionMarker/);
  assert.match(appSource, /TRAFFIC_SAMPLE_INTERVAL_MS/);
  assert.match(appSource, /TRAFFIC_MIN_WINDOW_MS/);
  assert.match(appSource, /TRAFFIC_MAX_WINDOW_MS/);
  assert.match(appSource, /DEFAULT_TRAFFIC_WINDOW_MS/);
  assert.match(appSource, /trafficWindowMs/);
  assert.match(appSource, /authorLabelMap/);
  assert.match(appSource, /createAuthorLabelMap/);
  assert.match(appSource, /formatAuthorName/);
  assert.match(appSource, /formatMessageTiming/);
  assert.match(appSource, /formatRelativeTime/);
  assert.match(appSource, /setCurrentTimeMs\(nowMs\(\)\)/);
  assert.match(appSource, /forceCloseConnection/);
  assert.match(appSource, /MockFaultClient/);
  assert.match(appSource, /지연 적용/);
  assert.match(appSource, /pong 1회 누락/);
  assert.match(appSource, /tail hook 1회 누락/);
  assert.match(appSource, /다음 요청 강제 close/);
  assert.match(appSource, /connectionLabel/);
  assert.match(appSource, /연결 강제 종료/);
  assert.match(appSource, /item\.sentAtMs === undefined \|\| item\.receivedAtMs === undefined/);
  assert.match(appSource, /setInterval/);
  assert.match(appSource, /sendMessage/);
  assert.match(appSource, /INITIAL_CLIENTS/);
  assert.equal(packageJson.scripts["web:dev"], "vite --host 127.0.0.1");
  assert.equal(packageJson.scripts["web:build"], "vite build");
  assert.equal(packageJson.scripts["web:check"], "tsc --noEmit -p tsconfig.web.json");
  assert.ok(packageJson.scripts["web:dev"]);
  assert.match(docsSource, /npm run start:mock/);
  assert.match(docsSource, /npm run web:dev/);
  assert.match(docsSource, /traffic timeline/);
  assert.match(docsSource, /샘플링/);
  assert.match(docsSource, /15초/);
  assert.match(docsSource, /3분/);
  assert.match(docsSource, /10초/);
  assert.match(docsSource, /작성자 이름/);
  assert.match(docsSource, /Aurora/);
  assert.match(docsSource, /mock fault panel/);
});

test("react demo compresses heartbeat into latest state and sorts messages newest first", () => {
  assert.equal(isDemoHeartbeatEvent("heartbeat.sent"), true);
  assert.equal(isDemoHeartbeatEvent("heartbeat.timeout"), true);
  assert.equal(isDemoHeartbeatEvent("connect.succeeded"), false);
  assert.deepEqual(createDemoHeartbeatView("heartbeat.sent", 100), {
    at: 100,
    label: "sent",
    detail: "최근 heartbeat 전송 완료",
    tone: "ok"
  });
  assert.equal(createDemoHeartbeatView("heartbeat.timeout", 200).tone, "error");

  const items: ChatSyncItem[] = [
    createItem("old", 1, 10),
    createItem("latest", 3, 30),
    createItem("middle", 2, 20),
    createItem("pending-newer", 0, 40)
  ];
  assert.deepEqual(
    latestFirstChatItems(items, 3).map((item) => item.text),
    ["pending-newer", "latest", "middle"]
  );
  assert.equal(items[0]?.sentAtMs, undefined);
});

test("react demo builds bounded traffic timelines for chart rendering", () => {
  const points = [
    createDemoTrafficPoint({
      at: 1_000,
      label: "connect.succeeded",
      queueDepth: 0,
      activeSyncs: 0,
      pendingOutboundMessages: 0,
      roomsNeedingSync: 0,
      eventCount: 1
    }),
    createDemoTrafficPoint({
      at: 2_000,
      label: "scheduler",
      queueDepth: 2,
      activeSyncs: 1,
      pendingOutboundMessages: 1,
      roomsNeedingSync: 2
    }),
    createDemoTrafficPoint({
      at: 3_000,
      label: "message.loop.confirmed_visible_ms",
      latencyMs: 120,
      heartbeatCount: 1
    })
  ];

  assert.equal(appendDemoTrafficPoint(points, createDemoTrafficPoint({ at: 4_000, label: "trim" }), 2).length, 2);
  assert.deepEqual(
    appendDemoTrafficPoint(points, createDemoTrafficPoint({ at: 4_000, label: "trim" }), 2).map((point) => point.label),
    ["message.loop.confirmed_visible_ms", "trim"]
  );

  const summary = summarizeDemoTraffic(points);
  const transitions = buildDemoTrafficTransitionLayouts(
    appendDemoTrafficTransitionMarker(
      appendDemoTrafficTransitionMarker([], { at: 1_000, label: "connection.closed", tone: "disconnected" }, 3),
      { at: 2_000, label: "connect.succeeded", tone: "connected" },
      3
    ),
    points
  );
  assert.equal(summary.sampleCount, 3);
  assert.equal(summary.windowMs, 2_000);
  assert.equal(summary.maxQueueDepth, 2);
  assert.equal(summary.maxLatencyMs, 120);
  assert.equal(summary.totalHeartbeats, 1);
  assert.equal(summary.totalEvents, 1);
  assert.equal(buildDemoTrafficPolyline(points, "queueDepth", 100, 50, 5), "5,45 50,5 95,45");
  assert.deepEqual(
    transitions.map((marker) => marker.tone),
    ["disconnected", "connected"]
  );
});

function createItem(text: string, serverSeq: number, createdAt: number): ChatSyncItem {
  return {
    id: text,
    type: "chat-message",
    roomId: "room",
    serverSeq,
    clientMessageId: text,
    authorId: "user:test",
    text,
    createdAt,
    state: serverSeq === 0 ? "pending" : "confirmed"
  };
}
