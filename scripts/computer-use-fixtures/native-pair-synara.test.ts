import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPUTER_WS_METHODS, ORCHESTRATION_WS_METHODS, WS_METHODS } from "@synara/contracts";
import { expect, it, vi } from "vitest";
import { blindNativeTrace } from "./native-pair-types.ts";
import { runSynaraTrial } from "./native-pair-synara.ts";

const connectOwner = vi.hoisted(() => vi.fn());
vi.mock("./packaged-client.ts", () => ({ connectPackagedOwner: connectOwner }));

it.each([
  { scenario: "provider failure", observedMs: 75 },
  { scenario: "completed provider output", observedMs: 75 },
  { scenario: "paginated usage", observedMs: 75 },
  { scenario: "another turn", observedMs: null },
  { scenario: "duplicate terminal", observedMs: null },
  { scenario: "conflicting terminal state", observedMs: null },
  { scenario: "terminal during cleanup", observedMs: null },
])(
  "measures only a confirmed terminal before teardown for $scenario",
  async ({ scenario, observedMs }) => {
    const home = await mkdtemp(join(tmpdir(), "native-pair-timing-"));
    let now = 0;
    let createdAt = 0;
    let dispatched = false;
    let revoked = false;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      connectOwner.mockResolvedValue({
        run: async (value: unknown) => value,
        close: async () => {},
        api: {
          [WS_METHODS.serverGetConfig]: () => ({ worktreesDir: join(home, "worktrees") }),
          [ORCHESTRATION_WS_METHODS.dispatchCommand]: ({ type }: { type: string }) => {
            if (type === "thread.create") createdAt = Date.now();
            if (type === "thread.turn.start") {
              dispatched = true;
              now += 50;
            }
          },
          [COMPUTER_WS_METHODS.setControlEnabled]: ({ enabled }: { enabled: boolean }) => {
            revoked = !enabled;
            now += 500;
            return { enabled, generation: 1 };
          },
          [ORCHESTRATION_WS_METHODS.getThreadDetailSnapshot]: ({
            threadId,
          }: {
            threadId: string;
          }) => {
            now += 25;
            if (scenario === "terminal during cleanup" && !revoked) throw new Error("disconnected");
            return {
              thread: {
                id: threadId,
                latestTurn: { turnId: "turn", state: "error" },
                activities: [],
              },
            };
          },
          [WS_METHODS.serverReadThreadDiagnostics]: ({
            source,
            threadId,
            cursor,
          }: {
            cursor?: string;
            source: string;
            threadId: string;
          }) => {
            const runtime = source === "runtime";
            if (
              runtime &&
              dispatched &&
              (scenario === "paginated usage" || scenario === "another turn")
            ) {
              const usage = (fields: Record<string, unknown>, total: number) => ({
                type: "thread.token-usage.updated",
                payload: {
                  usage: {
                    ...fields,
                    cumulativeUsage: { inputTokens: total, cachedInputTokens: 0, outputTokens: 2 },
                  },
                },
              });
              const tool = {
                itemType: "mcp_tool_call",
                data: {
                  item: { tool: "computer_get_state", server: "synara", callId: "private-call" },
                },
              };
              const rows: { type: string; payload?: unknown }[] = [
                { type: "session.started" },
                usage({ lastInputTokens: 901 }, 10),
                { type: "turn.started" },
                usage({ lastInputTokens: 902 }, 20),
                {
                  type: "item.completed",
                  payload: { itemType: "reasoning", detail: "private-output" },
                },
                usage(
                  { lastInputTokens: 104, lastCachedInputTokens: 32, lastOutputTokens: 0 },
                  114,
                ),
                usage(
                  { lastInputTokens: "[redacted]", lastOutputTokens: -1, other: "private-output" },
                  114,
                ),
                usage({ lastOutputTokens: null }, 114),
                { type: "item.completed", payload: { itemType: "assistant_message" } },
                { type: "item.started", payload: tool },
                usage({ lastInputTokens: 903 }, 1017),
                { type: "item.completed", payload: tool },
                { type: "turn.completed", payload: { state: "failed" } },
              ];
              const events = rows.map(({ type, payload }, i) => ({
                type,
                detail: { payload },
                sequence: i + 1,
                eventId: String(i + 1),
                turnId:
                  i === 0 || i === 3
                    ? null
                    : scenario === "another turn" && i === 7
                      ? "different-turn"
                      : "turn",
                createdAt: new Date(createdAt + (i === 9 || i === 10 ? 8 : i) * 10).toISOString(),
              }));
              return {
                threadId,
                events: (cursor ? events.slice(0, 8) : events.slice(6)).reverse(),
                ...(cursor ? {} : { nextCursor: "older" }),
                coverage: {
                  source: "provider_runtime_events",
                  oldestRetainedSequence: 1,
                  retainedForThread: events.length,
                  highWaterSequence: events.length,
                  pageHasOlder: !cursor,
                  durableSourceComplete: true,
                },
              };
            }
            const types = runtime
              ? dispatched
                ? ["session.started", "turn.started", "turn.completed"]
                : []
              : dispatched
                ? ["thread.created", "thread.turn-start-requested"]
                : ["thread.created"];
            if (runtime && dispatched && scenario === "duplicate terminal")
              types.push("turn.completed");
            if (runtime && dispatched && scenario === "completed provider output") {
              types.splice(
                2,
                0,
                "item.completed",
                "item.completed",
                "item.completed",
                "item.started",
              );
            }
            const events = types.map((type, i) => ({
              type,
              sequence: i + 1,
              eventId: String(i + 1),
              occurredAt: new Date(createdAt + i).toISOString(),
              createdAt:
                scenario === "duplicate terminal" && i === 3
                  ? null
                  : new Date(createdAt + i * 10).toISOString(),
              turnId: type === "session.started" ? null : "turn",
              detail: {
                payload:
                  type === "turn.completed"
                    ? { state: scenario === "conflicting terminal state" ? "completed" : "failed" }
                    : type === "item.completed"
                      ? {
                          itemType: ["user_message", "reasoning", "assistant_message"][i - 2],
                          detail: "private fixture output",
                        }
                      : type === "item.started"
                        ? {
                            itemType: "mcp_tool_call",
                            data: {
                              item: { tool: "computer_get_state", server: "synara", callId: "one" },
                            },
                          }
                        : {},
              },
            }));
            return {
              threadId,
              events,
              coverage: {
                source: runtime ? "provider_runtime_events" : "orchestration_events",
                oldestRetainedSequence: events.length ? 1 : null,
                retainedForThread: events.length,
                highWaterSequence: events.length,
                pageHasOlder: false,
                durableSourceComplete: true,
              },
            };
          },
        },
      });
      const trace = await runSynaraTrial({
        cdpPort: 1,
        instanceHome: home,
        workspace: home,
        model: "fixture",
        effort: "low",
        prompt: "fixture prompt",
        timeoutMs: 5_000,
      });
      expect(trace.dispatchToTerminalObservationMs).toBe(observedMs);
      const blind = blindNativeTrace(trace, now);
      expect(blind).toMatchObject({
        adapterElapsedMs: now,
        dispatchToTerminalObservationMs: observedMs,
      });
      if (scenario === "paginated usage") {
        expect(trace.beforeFirstNativeCall).toEqual([
          { ms: 20, kind: "reasoning" },
          {
            ms: 30,
            kind: "usage",
            lastInputTokens: 104,
            lastCachedInputTokens: 32,
            lastOutputTokens: 0,
          },
          { ms: 40, kind: "usage", lastInputTokens: null, lastOutputTokens: null },
          { ms: 50, kind: "usage", lastOutputTokens: null },
          { ms: 60, kind: "assistant_message" },
        ]);
        expect(trace.inputTokens).toBe(1007);
        expect(JSON.stringify(trace)).not.toMatch(/private-output|private-call/);
        expect(blind.inputTokens).toBe(1007);
        expect(JSON.stringify(blind)).not.toMatch(
          /beforeFirstNativeCall|lastInputTokens|lastCachedInputTokens|lastOutputTokens|assistant_message|reasoning/,
        );
      } else if (scenario === "another turn") {
        expect(trace.beforeFirstNativeCall).toBeNull();
      } else if (scenario === "completed provider output") {
        expect(trace.events.filter((event) => event.kind === "item.completed")).toEqual([
          { ms: 20, kind: "item.completed" },
          { ms: 30, kind: "item.completed" },
        ]);
        expect(trace.events).toContainEqual({
          ms: 40,
          kind: "tool.started",
          tool: "computer_get_state",
        });
        expect(JSON.stringify(trace)).not.toContain("private fixture output");
        expect(trace.providerWallMs).toBe(50);
      } else if (scenario !== "duplicate terminal") {
        expect(trace.providerWallMs).toBe(10);
        expect(trace.terminal).toBe("error");
      } else {
        expect(trace.issues).toContain("provider-terminal-missing-or-ambiguous");
      }
    } finally {
      clock.mockRestore();
      await rm(home, { recursive: true, force: true });
    }
  },
);
