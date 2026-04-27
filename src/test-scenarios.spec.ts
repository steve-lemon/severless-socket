import assert from "node:assert/strict";
import test from "node:test";

import { TEST_SCENARIOS, type ScenarioCategory } from "./test-scenarios.js";

test("scenario catalog has unique IDs", () => {
  const ids = TEST_SCENARIOS.map((scenario) => scenario.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("scenario catalog entries are automation-ready", () => {
  for (const scenario of TEST_SCENARIOS) {
    assert.match(scenario.id, /^[A-Z]+-\d{3}$/);
    assert.ok(scenario.title.length > 0);
    assert.ok(scenario.goal.length > 0);
    assert.ok(scenario.preconditions.length > 0);
    assert.ok(scenario.steps.length > 0);
    assert.ok(scenario.expectedResults.length > 0);
    assert.ok(scenario.observables.length > 0);
    assert.ok(scenario.verification.specStrategy.length > 0);
    assert.ok(scenario.verification.assertions.length > 0);
  }
});

test("scenario catalog covers core risk areas", () => {
  const categories = new Set(TEST_SCENARIOS.map((scenario) => scenario.category));
  const requiredCategories: ScenarioCategory[] = [
    "auth",
    "session",
    "connection",
    "messaging",
    "chunking",
    "reliability",
    "multi-client"
  ];
  for (const required of requiredCategories) {
    assert.ok(categories.has(required));
  }
});

test("scenario catalog includes immediately executable scenarios", () => {
  const executableNow = TEST_SCENARIOS.filter((scenario) => scenario.verification.automationLevel === "now");
  assert.ok(executableNow.length >= 3);
});
