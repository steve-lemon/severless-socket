import assert from "node:assert/strict";
import test from "node:test";

import { SocketError } from "../core/errors.js";

test("client socket error wrapper rebuilds standardized server errors", () => {
  const error = SocketError.fromPayload({
    code: "410",
    name: "SESSION_EXPIRED",
    message: "410 SESSION_EXPIRED - Session is missing or expired. @requireSession()",
    retryable: true
  });

  assert.equal(error.statusCode, 410);
  assert.equal(error.nameCode, "SESSION_EXPIRED");
  assert.equal(error.retryable, true);
  assert.equal(error.message, "410 SESSION_EXPIRED - Session is missing or expired. @handleMessage()");
});
