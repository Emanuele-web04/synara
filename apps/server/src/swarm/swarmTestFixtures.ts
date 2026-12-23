import {
  type ModelSelection,
  ProjectId,
  type SwarmRecord,
  type SwarmTaskRecord,
  ThreadId,
} from "@synara/contracts";

export const CLAUDE = { provider: "claudeAgent", model: "claude-opus-5-6" } as const;
export const CODEX = { provider: "codex", model: "gpt-5.5" } as const;
const NOW = "2026-12-01T10:00:00.000Z";

export function swarmFixture(id: string, overrides: Partial<SwarmRecord> = {}): SwarmRecord {
  return {
    id,
    threadId: ThreadId.makeUnsafe(`${id}-chat`),
    projectId: ProjectId.makeUnsafe("project"),
    title: "Migrate routes",
    objective: "Move every route to v2",
    fingerprint: "plan",
    status: "proposed",
    limits: { maxConcurrentWorkers: 2, usageStopPercent: 80 },
    verifierTargets: [],
    unmeteredProviders: [],
    usageHolds: [],
    probeCleared: false,
    pendingWake: null,
    revision: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

export function swarmTaskFixtures(
  swarmId: string,
  count: number,
  options: { readonly probes?: number; readonly target?: ModelSelection } = {},
): SwarmTaskRecord[] {
  return Array.from({ length: count }, (_, taskIndex) => ({
    id: `${swarmId}:${taskIndex}`,
    swarmId,
    taskIndex,
    key: `task-${taskIndex}`,
    title: `Task ${taskIndex}`,
    prompt: `Do task ${taskIndex}`,
    state: "queued" as const,
    probe: taskIndex < (options.probes ?? 0),
    target: options.target ?? CLAUDE,
    workerThreadId: null,
    verifierThreadId: null,
    verdict: null,
    resultSummary: null,
    slotHeld: false,
    baseRef: null,
    attempt: 0,
    verifierAttempt: 0,
    workerReport: null,
    verifierReport: null,
    revision: 0,
    createdAt: NOW,
    updatedAt: NOW,
  }));
}
