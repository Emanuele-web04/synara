import { ProjectId, type Swarm, type SwarmTask, ThreadId } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "~/i18n";

import { SwarmCard } from "./SwarmCard";
import {
  swarmActiveThreadId,
  swarmRefetchInterval,
  swarmStep,
  swarmTeams,
} from "./swarmCard.logic";
import { SwarmAgents } from "./SwarmDockPane";

const NOW = "2026-12-01T10:00:00.000Z";
const task = (index: number, overrides: Partial<SwarmTask> = {}): SwarmTask => ({
  id: `task-${index}`,
  key: `task-${index}`,
  title: `Route ${index}`,
  state: "queued",
  probe: false,
  target: { provider: "claudeAgent", model: "claude-opus-5-6" },
  workerThreadId: null,
  verifierThreadId: null,
  verdict: null,
  resultSummary: null,
  revision: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const swarm = (overrides: Partial<Swarm> = {}): Swarm => ({
  id: "swarm-1",
  threadId: ThreadId.makeUnsafe("chat"),
  projectId: ProjectId.makeUnsafe("project"),
  title: "Migrate routes",
  status: "proposed",
  limits: { maxConcurrentWorkers: 6, usageStopPercent: 80 },
  verifierTargets: [],
  unmeteredProviders: [],
  usageHolds: [],
  tasks: [task(0, { probe: true }), task(1)],
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

function render(value: Swarm): string {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["swarm", value.id], value);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <SwarmCard swarmId={value.id} />
    </QueryClientProvider>,
  );
}

const codex = { provider: "codex", model: "gpt-5.5" } as const;

describe("SwarmCard", () => {
  it("shows who does what and the limits before anything starts", () => {
    const markup = render(
      swarm({
        unmeteredProviders: ["cursor"],
        verifierTargets: [codex],
        tasks: [
          task(0, { probe: true, team: "Move the routes" }),
          task(1, { team: "Move the routes" }),
          task(2, { team: "Write the tests", target: codex }),
        ],
      }),
    );
    expect(markup).toMatch(/aria-label="Claude".*Move the routes.*2 agents/);
    expect(markup).toMatch(/aria-label="Codex".*Write the tests.*1 agent</);
    expect(markup).toContain("Check every result");
    expect(markup).toContain(
      "Up to 3 at a time. No new agents past 80% usage. Not covered, because usage cannot be read: Cursor. 1 goes first as a test.",
    );
    expect(markup).toContain("Approve");
    expect(markup).toContain("Dismiss");
  });

  it("shows progress per team and offers no approval once it runs", () => {
    const markup = render(
      swarm({
        status: "running",
        tasks: [
          task(0, { state: "completed", team: "Move" }),
          task(1, { state: "failed", team: "Move" }),
          task(2, { state: "waiting", team: "Test", target: codex }),
        ],
      }),
    );
    expect(markup).toMatch(/1 of 3.*Move.*1 failed.*1 of 2.*Test.*1 needs you.*0 of 1/);
    expect(markup).not.toContain("Approve");
  });
});

describe("SwarmAgents", () => {
  const renderPanel = (value: Swarm) =>
    renderToStaticMarkup(
      <SwarmAgents
        swarm={value}
        isStopping={false}
        error={null}
        onStop={() => {}}
        onOpenThread={() => {}}
      />,
    );

  it("puts agents that need the user first, then the working ones, and can stop", () => {
    const markup = renderPanel(
      swarm({
        status: "running",
        tasks: [
          task(0, { state: "completed", resultSummary: "Moved it" }),
          task(1, { state: "working", workerThreadId: ThreadId.makeUnsafe("one") }),
          task(2, { state: "waiting", workerThreadId: ThreadId.makeUnsafe("two") }),
          task(3),
          task(4, { state: "failed", resultSummary: "Build broke" }),
        ],
      }),
    );
    expect(markup).toMatch(/1 of 5 done.*Stop.*Route 2.*Review.*Working · 1.*Route 1/);
    expect(markup).toMatch(/Not finished · 1.*Waiting to start · 1.*Done · 1/);
  });

  it("lists every agent of a plan and has nothing to stop", () => {
    const markup = renderPanel(swarm());
    expect(markup).toMatch(/Waiting to start · 2.*Route 0.*Route 1/);
    expect(markup).not.toContain("Stop");
  });
});

describe("swarm card data", () => {
  it("stops polling once the swarm can no longer change", () => {
    expect(swarmRefetchInterval(swarm({ status: "running" }))).toBeGreaterThan(0);
    expect(swarmRefetchInterval(swarm({ status: "paused" }))).toBeGreaterThan(0);
    for (const status of ["completed", "stopped", "dismissed"] as const) {
      expect(swarmRefetchInterval(swarm({ status }))).toBe(false);
    }
  });

  it("splits a team by model and names tasks without a team after theirs", () => {
    const teams = swarmTeams([
      task(0, { team: "Test" }),
      task(1, { team: "Test", target: codex }),
      task(2, { target: codex }),
      task(3, { team: "Test", state: "completed" }),
    ]);
    expect(teams.map(({ name, model, total, done }) => ({ name, model, total, done }))).toEqual([
      { name: "Test", model: "Claude Opus 5.6", total: 2, done: 1 },
      { name: "Test", model: "GPT-5.5", total: 1, done: 0 },
      { name: "GPT-5.5", model: null, total: 1, done: 0 },
    ]);
  });

  it("opens the verifier while it works and the worker once the task settles", () => {
    const threads = {
      workerThreadId: ThreadId.makeUnsafe("worker"),
      verifierThreadId: ThreadId.makeUnsafe("verifier"),
    };
    expect(swarmActiveThreadId(task(0, { ...threads, state: "waiting" }))).toBe("verifier");
    expect(swarmActiveThreadId(task(1, { ...threads, state: "completed" }))).toBe("worker");
  });

  it("describes steps in plain words instead of shell wrappers and tool names", () => {
    const entry = { id: "step", createdAt: NOW, label: "Bash", tone: "tool" } as const;
    expect(swarmStep({ ...entry, toolName: "synara_swarm_report" }, false, t).title).toBe(
      "Synara reported its result",
    );
    const command = `/bin/zsh -lc "sed -n '1,20p' README.md"`;
    expect(swarmStep({ ...entry, command }, false, t)).toEqual({
      title: "Read",
      preview: "README.md",
    });
    expect(swarmStep({ ...entry, command }, true, t).title).toBe("Reading");
    expect(
      swarmStep(
        { ...entry, itemType: "file_change", changedFiles: ["/work/docs/it.md"] },
        false,
        t,
      ),
    ).toEqual({ title: "Edited", preview: "it.md" });
  });
});
