import assert from "node:assert/strict";
import test from "node:test";

import { SocketError, formatSocketErrorMessage } from "./errors.js";

test("socket error message format follows 4XX SOME - message @func()", () => {
  const message = formatSocketErrorMessage(413, "PACKET_TOO_LARGE", "Packet exceeds limit", "handleIncoming");
  assert.equal(message, "413 PACKET_TOO_LARGE - Packet exceeds limit @handleIncoming()");
});

test("socket error wraps internal errors and preserves metadata", () => {
  const wrapped = SocketError.wrap(new Error("boom"), {
    statusCode: 500,
    nameCode: "INTERNAL_RUNTIME_ERROR",
    message: "Unexpected runtime failure",
    functionName: "invoke",
    retryable: false
  });

  assert.equal(wrapped.name, "SocketError");
  assert.equal(wrapped.statusCode, 500);
  assert.equal(wrapped.message, "500 INTERNAL_RUNTIME_ERROR - Unexpected runtime failure @invoke()");
  assert.ok(wrapped.cause instanceof Error);
});

test("socket error can be rebuilt from wire payload", () => {
  const error = SocketError.fromPayload({
    code: "401",
    name: "AUTH_REJECTED",
    message: "401 AUTH_REJECTED - Invalid token @handleSessionInit()",
    retryable: false
  });

  assert.equal(error.statusCode, 401);
  assert.equal(error.nameCode, "AUTH_REJECTED");
  assert.equal(error.message, "401 AUTH_REJECTED - Invalid token @handleMessage()");
});
