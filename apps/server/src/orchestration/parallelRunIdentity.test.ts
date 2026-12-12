import { expect, it } from "vitest";

import { parallelRunAttemptCommandId, parallelRunAttemptThreadId } from "./parallelRunIdentity";

const runId = "5400c2ed-3c70-4309-abd4-502616e47a71";

it("reserves the attempt thread and command identities", () => {
  expect(parallelRunAttemptThreadId(runId, 0)).toBe(`parallel-${runId}-0`);
  for (const phase of ["create", "attach", "start"] as const) {
    expect(parallelRunAttemptCommandId(runId, phase, 2)).toBe(`parallel:${runId}:${phase}:2`);
  }
});
