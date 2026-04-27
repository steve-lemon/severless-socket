import test from "node:test";
import assert from "node:assert/strict";

import { ProfileServiceClient as ProfileServiceClientFacade } from "./profile-client.js";
import { SessionClientLayer as SessionClientLayerFacade } from "./session-layer.js";
import {
  createDefaultWebSocketFactory as createDefaultWebSocketFactoryFacade,
  createRequestId as createRequestIdFacade,
  decodeSocketData as decodeSocketDataFacade
} from "./runtime.js";
import { createNodeWebSocketFactory as createNodeWebSocketFactoryFacade } from "./node-websocket.js";
import { ProfileServiceClient as ProfileServiceClientV1 } from "../client-v1/profile-client.js";
import { SessionClientLayer as SessionClientLayerV1 } from "../client-v1/session-layer.js";
import {
  createDefaultWebSocketFactory as createDefaultWebSocketFactoryV1,
  createRequestId as createRequestIdV1,
  decodeSocketData as decodeSocketDataV1
} from "../client-v1/runtime.js";
import { createNodeWebSocketFactory as createNodeWebSocketFactoryV1 } from "../client-v1/node-websocket.js";

test("client facade keeps client-v1 session layer export", () => {
  assert.strictEqual(SessionClientLayerFacade, SessionClientLayerV1);
});

test("client facade keeps client-v1 profile service export", () => {
  assert.strictEqual(ProfileServiceClientFacade, ProfileServiceClientV1);
});

test("client facade keeps client-v1 runtime exports", () => {
  assert.strictEqual(createRequestIdFacade, createRequestIdV1);
  assert.strictEqual(createDefaultWebSocketFactoryFacade, createDefaultWebSocketFactoryV1);
  assert.strictEqual(decodeSocketDataFacade, decodeSocketDataV1);
  assert.strictEqual(createNodeWebSocketFactoryFacade, createNodeWebSocketFactoryV1);
});
