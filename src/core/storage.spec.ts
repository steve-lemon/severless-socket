import assert from "node:assert/strict";
import test from "node:test";

import { ProfileStorageSupport, SessionStorageSupport, StorageNotFoundError } from "./storage.js";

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

test("profile storage support preserves thumbnail inline data", async () => {
  const storage = new ProfileStorageSupport();
  const saved = await storage.set("profile-1", {
    id: "profile-1",
    type: "profile",
    displayName: "alice",
    updatedAt: 100,
    thumbnail: {
      contentType: "image/png",
      data: "base64-data",
      byteLength: 11,
      checksum: "checksum",
      receivedFiles: ["/tmp/example.part"]
    }
  });

  assert.equal(saved.thumbnail?.contentType, "image/png");
  assert.equal(saved.thumbnail?.data, "base64-data");
  assert.deepEqual(saved.thumbnail?.receivedFiles, ["/tmp/example.part"]);
});
