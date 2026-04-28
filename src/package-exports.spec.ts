import assert from "node:assert/strict";
import test from "node:test";

import {
  nowMs,
  ProfileServiceClient,
  SessionClientLayer,
  SocketError
} from "serverless-socket";
import { SessionClientLayer as ClientSessionLayer } from "serverless-socket/client";
import { SessionClientLayer as ClientV1SessionLayer } from "serverless-socket/client-v1";
import { ChatSyncClientV2 } from "serverless-socket/client-v2";
import { InMemoryNoSqlStorage, SocketError as CoreSocketError } from "serverless-socket/core";
import { createNodeWebSocketFactory } from "serverless-socket/node";
import { ServerRuntime } from "serverless-socket/server";

test("package exports expose the stable client entrypoint", () => {
  assert.equal(SessionClientLayer, ClientSessionLayer);
  assert.equal(SessionClientLayer, ClientV1SessionLayer);
  assert.equal(typeof ProfileServiceClient, "function");
  assert.equal(typeof nowMs(), "number");
  assert.ok(new SocketError("REQUEST_TIMEOUT", { functionName: "packageExports" }) instanceof SocketError);
});

test("package exports expose optional v2, node, core, and server entrypoints", () => {
  assert.equal(typeof ChatSyncClientV2, "function");
  assert.equal(typeof createNodeWebSocketFactory, "function");
  assert.equal(typeof InMemoryNoSqlStorage, "function");
  assert.equal(CoreSocketError, SocketError);
  assert.equal(typeof ServerRuntime, "function");
});
