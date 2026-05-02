import test from "node:test";
import assert from "node:assert/strict";
import { alertFor, isCompleteRca } from "../src/server.js";

test("RCA validation rejects missing mandatory fields", () => {
  assert.equal(isCompleteRca({ rootCauseCategory: "Capacity" }), false);
});

test("RCA validation accepts complete RCA payloads", () => {
  assert.equal(
    isCompleteRca({
      startTime: "2026-05-02T10:00:00.000Z",
      endTime: "2026-05-02T10:12:00.000Z",
      rootCauseCategory: "Capacity",
      fixApplied: "Scaled writer pool",
      preventionSteps: "Added saturation alert"
    }),
    true
  );
});

test("alerting strategy maps RDBMS outages to P0 pager alerts", () => {
  assert.deepEqual(alertFor("RDBMS"), {
    severity: "P0",
    channel: "pager",
    responderGroup: "database-oncall"
  });
});
