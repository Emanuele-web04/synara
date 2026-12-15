import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runInstalledTrial } from "./native-pair-codex.ts";

async function runFakeCli(body: string) {
  const dir = await mkdtemp(join(tmpdir(), "native-pair-codex-"));
  try {
    const workspace = join(dir, "workspace");
    const cli = join(dir, "fake-cli");
    await mkdir(workspace, { mode: 0o700 });
    await writeFile(cli, `#!/bin/sh\ncat >/dev/null\n${body}\n`, { mode: 0o700 });
    return await runInstalledTrial({
      cli,
      workspace,
      model: "fixture",
      effort: "low",
      prompt: "private-fixture-prompt",
      timeoutMs: 5_000,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it.skipIf(process.platform === "win32")(
  "measures a completed turn after a startup diagnostic and preserves the native call's failure",
  async () => {
    const trace = await runFakeCli(`sleep 0.10
cat <<'JSONL'
{"type":"thread.started","thread_id":"private-fixture-id"}
{"type":"item.completed","item":{"type":"error","message":"private-fixture-diagnostic"}}
{"type":"turn.started"}
{"type":"item.completed","item":{"type":"agent_message","text":"private-fixture-plan"}}
{"type":"item.started","item":{"type":"mcp_tool_call","server":"cua_repl","tool":"js","arguments":{"code":"private-fixture-input"},"status":"in_progress"}}
{"type":"item.completed","item":{"type":"mcp_tool_call","server":"cua_repl","tool":"js","error":{"message":"private-fixture-error"},"status":"failed"}}
{"type":"item.completed","item":{"type":"agent_message","text":"private-fixture-result"}}
{"type":"item.completed","item":{"type":"agent_message","text":"private-fixture-summary"}}
{"type":"turn.completed","usage":{"input_tokens":53547,"cached_input_tokens":38528,"output_tokens":139}}
JSONL`);
    expect(trace).toMatchObject({
      terminal: "completed",
      turns: 1,
      providerWallMs: expect.any(Number),
      inputTokens: 53547,
      cachedInputTokens: 38528,
      outputTokens: 139,
      issues: [],
    });
    expect(trace.dispatchToTerminalObservationMs! - trace.providerWallMs!).toBeGreaterThanOrEqual(
      75,
    );
    expect(trace.events.filter((event) => event.tool)).toMatchObject([
      { kind: "tool.started", tool: "cua_repl.js", status: "in_progress" },
      { kind: "tool.completed", tool: "cua_repl.js", status: "failed" },
    ]);
    expect(JSON.stringify(trace)).not.toContain("private-fixture");
  },
);

it.skipIf(process.platform === "win32").each([
  { types: ["turn.started", "turn.failed"], timed: true },
  { types: ["turn.started"], timed: false },
  { types: ["turn.started", "turn.completed", "turn.completed"], timed: false },
  { types: ["turn.started", "turn.started", "turn.completed"], timed: false },
])(
  "reports a dispatch time only for a single matched terminal in $types",
  async ({ types, timed }) => {
    const lines = types.map((type) => JSON.stringify({ type })).join("\n");
    const trace = await runFakeCli(`cat <<'JSONL'\n${lines}\nJSONL`);
    expect(trace.dispatchToTerminalObservationMs).toEqual(timed ? expect.any(Number) : null);
    if (timed) expect(trace.terminal).toBe("failed");
  },
);
