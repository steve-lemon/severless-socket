import type { MockFaultProfile, MockFaultSnapshot } from "../core/types.js";

import type { SessionClientLayer } from "./session-layer.js";

/**
 * Low-level mock fault utility.
 *
 * This talks to the local mock server through normal request/response
 * messages so the same flow can be reused by demos, tests, and ad-hoc scripts.
 */
export class MockFaultClient {
  constructor(private readonly sessionLayer: Pick<SessionClientLayer, "invoke">) {}

  async get(): Promise<MockFaultSnapshot> {
    return this.sessionLayer.invoke<MockFaultSnapshot>(
      "mock.fault.get",
      { action: "mock.fault.get" },
      { retryable: false }
    );
  }

  async set(profile: MockFaultProfile): Promise<MockFaultSnapshot> {
    return this.sessionLayer.invoke<MockFaultSnapshot>(
      "mock.fault.set",
      {
        action: "mock.fault.set",
        profile
      },
      { retryable: false }
    );
  }

  async clear(): Promise<MockFaultSnapshot> {
    return this.sessionLayer.invoke<MockFaultSnapshot>(
      "mock.fault.clear",
      { action: "mock.fault.clear" },
      { retryable: false }
    );
  }
}

export type { MockFaultClosePlan, MockFaultProfile, MockFaultSnapshot } from "../core/types.js";
