import assert from "node:assert/strict";
import test from "node:test";

import { SessionStorageSupport, StorageNotFoundError } from "./storage.js";

test("session storage support saves and reads a session record", async () => {
  const storage = new SessionStorageSupport();
  const saved = await storage.set("session-1", {
    id: "session-1",
    type: "session",
    userId: "user-1",
    client: "node",
    createdAt: 100,
    expiresAt: 200,
    lastSeenAt: 100,
    subscriptions: ["chat:lobby"],
    authToken: "valid-test-token"
  });

  const loaded = await storage.get("session-1");

  assert.equal(saved.id, "session-1");
  assert.equal(loaded.userId, "user-1");
  assert.deepEqual(loaded.subscriptions, ["chat:lobby"]);
});

test("session storage support throws 404 for missing records by default", async () => {
  const storage = new SessionStorageSupport();

  await assert.rejects(() => storage.get("missing-session"), StorageNotFoundError);
});

test("session storage support normalizes partial bodies into models", () => {
  const storage = new SessionStorageSupport();
  const model = storage.bodyToModel({
    userId: "user-1",
    subscriptions: ["a", "b"]
  });

  assert.equal(model.type, "session");
  assert.equal(model.userId, "user-1");
  assert.deepEqual(model.subscriptions, ["a", "b"]);
  assert.ok(typeof model.id === "string");
});
