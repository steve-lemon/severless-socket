import assert from "node:assert/strict";
import test from "node:test";

import { getServerTimeOffsetMs, nowMs, setServerTimeOffsetMs, syncServerTime } from "./time.js";

test("nowMs applies configured server offset", () => {
  const previousOffset = getServerTimeOffsetMs();
  try {
    setServerTimeOffsetMs(2_500);
    const drift = nowMs() - Date.now();
    assert.ok(drift >= 2_400 && drift <= 2_600);
  } finally {
    setServerTimeOffsetMs(previousOffset);
  }
});

test("syncServerTime updates offset from server epoch", () => {
  const previousOffset = getServerTimeOffsetMs();
  try {
    const targetOffset = 4_000;
    syncServerTime(Date.now() + targetOffset);
    const drift = nowMs() - Date.now();
    assert.ok(drift >= 3_900 && drift <= 4_100);
  } finally {
    setServerTimeOffsetMs(previousOffset);
  }
});
