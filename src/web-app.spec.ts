import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { ChatSyncItem } from "./client-v2/types.js";
import {
  createDemoHeartbeatView,
  isDemoHeartbeatEvent,
  latestFirstChatItems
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
  assert.match(appSource, /sendMessage/);
  assert.match(appSource, /INITIAL_CLIENTS/);
  assert.equal(packageJson.scripts["web:dev"], "vite --host 127.0.0.1");
  assert.equal(packageJson.scripts["web:build"], "vite build");
  assert.equal(packageJson.scripts["web:check"], "tsc --noEmit -p tsconfig.web.json");
  assert.ok(packageJson.scripts["web:dev"]);
  assert.match(docsSource, /npm run start:mock/);
  assert.match(docsSource, /npm run web:dev/);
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
