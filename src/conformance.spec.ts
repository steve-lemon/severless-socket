import assert from "node:assert/strict";
import test from "node:test";

import { compareTraces, runBasicHandshakeTrace, startLocalMock, type TargetRuntime } from "./core/conformance.js";

const MOCK_PORT = 8792;
const MOCK_URL = `ws://127.0.0.1:${MOCK_PORT}/ws`;

test("conformance trace can be captured from the mock target", async () => {
  const target: TargetRuntime = {
    name: "mock",
    url: MOCK_URL,
    start: (logs) => startLocalMock(MOCK_URL, MOCK_PORT, logs)
  };

  const trace = await runBasicHandshakeTrace(target);

  assert.ok(trace.events.some((event) => event.type === "session.created"));
  assert.ok(trace.logs.some((event) => event.event === "message.received"));
  assert.ok(trace.logs.some((event) => event.event === "message.sent"));
});

test("conformance log comparison normalizes environment-specific identifiers", async () => {
  const target: TargetRuntime = {
    name: "mock",
    url: MOCK_URL,
    start: (logs) => startLocalMock(MOCK_URL, MOCK_PORT, logs)
  };

  const left = await runBasicHandshakeTrace(target);
  const right = await runBasicHandshakeTrace(target);
  const comparison = compareTraces(left, right);

  assert.equal(comparison.matches, true);
  assert.equal(comparison.logMatches, true);
});

test("real target conformance is opt-in and skipped without endpoint", { skip: !process.env.REAL_SERVER_URL }, async () => {
  const mockTarget: TargetRuntime = {
    name: "mock",
    url: MOCK_URL,
    start: (logs) => startLocalMock(MOCK_URL, MOCK_PORT, logs)
  };
  const realTarget: TargetRuntime = {
    name: "real",
    url: process.env.REAL_SERVER_URL as string
  };

  const mockTrace = await runBasicHandshakeTrace(mockTarget);
  const realTrace = await runBasicHandshakeTrace(realTarget);
  const comparison = compareTraces(mockTrace, realTrace);

  assert.equal(comparison.matches, true);
});
