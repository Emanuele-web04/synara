#!/usr/bin/env node
// Deterministic protocol peer. Only the CLI process is substituted: orchestration,
// persistence, approvals, provider adapter and network routes are the real app.
import fs from "node:fs";
import readline from "node:readline";
import path from "node:path";
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.134.0");
  process.exit(0);
}
const root = process.env.DESIGN_CANVAS_FIXTURE_ROOT ?? process.env.HOME;
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const record = (value) =>
  fs.appendFileSync(path.join(root, "fixture-provider.jsonl"), `${JSON.stringify(value)}\n`);
let threadId = "fixture-thread";
let threadCwd;
let gatewayAuthorization;
let turnId;
let ticker;
const notify = (method, params) => send({ method, params: { threadId, turnId, ...params } });
record({ kind: "process", pid: process.pid });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (!request.method && request.id === 9900) {
    record({ kind: "approved", decision: request.result?.decision });
    return;
  }
  if (!request.method || request.id === undefined) return;
  const reply = (result) => send({ id: request.id, result });
  if (request.method === "account/read") return reply({ account: { type: "apiKey" } });
  if (request.method === "model/list")
    return reply({
      data: [
        {
          id: "gpt-6-astra",
          model: "gpt-6-astra",
          displayName: "Fixture",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
      nextCursor: null,
    });
  if (request.method.startsWith("thread/")) {
    if (request.method === "thread/start" || request.method === "thread/resume") {
      threadCwd = request.params?.cwd;
      gatewayAuthorization =
        request.params?.config?.mcp_servers?.synara?.http_headers?.Authorization;
    }
    threadId = request.params?.threadId ?? threadId;
    return reply({ thread: { id: threadId, cwd: request.params?.cwd, turns: [] } });
  }
  if (request.method === "turn/start") {
    turnId = `fixture-turn-${Date.now()}`;
    const itemId = `${turnId}-message`;
    const inputText = (request.params?.input ?? [])
      .map((item) => (typeof item.text === "string" ? item.text : ""))
      .join("\n");
    const routing =
      /<synara_canvas_context>[\s\S]*?workId="([a-zA-Z0-9_-]+)", pageId="([a-zA-Z0-9_-]+)"/.exec(
        inputText,
      );
    record({
      kind: "turn",
      turnId,
      pid: process.pid,
      ...(routing ? { canvas: { workId: routing[1], pageId: routing[2] } } : {}),
    });
    const approval = inputText.includes("APPROVAL FIXTURE");
    const remoteMcp = inputText.includes("REMOTE MCP FIXTURE");
    const handoffContinuation = inputText.includes(
      "Pick up the parser work from the transferred checkout.",
    );
    const handoffSource = inputText.includes("Please finish the parser update.");
    if (handoffContinuation) {
      record({
        kind: "handoff-continuation",
        cwd: threadCwd,
        hasContext: inputText.includes("<handoff_context>") && handoffSource,
      });
    }
    reply({ turn: { id: turnId } });
    setTimeout(() => {
      notify("turn/started", { turn: { id: turnId, status: "inProgress", items: [] } });
      notify("item/started", { item: { type: "agentMessage", id: itemId, text: "" } });
      const initialText = handoffSource
        ? "The parser changes are staged. I left the newest edit in the working tree for the next pass."
        : "REMOTE STREAM STARTED";
      notify("item/agentMessage/delta", { itemId, delta: initialText });
      if (remoteMcp) {
        void (async () => {
          const plan = JSON.parse(
            fs.readFileSync(path.join(root, "mcp-fixture-plan.json"), "utf8"),
          );
          if (plan.warmupMs)
            await new Promise((resolve) => setTimeout(resolve, Math.min(plan.warmupMs, 5000)));
          const results = [];
          for (const step of plan.steps) {
            const response = await fetch(plan.endpoint, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: gatewayAuthorization,
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: results.length + 1,
                method: step.method ?? "tools/call",
                params: step.params ?? step,
              }),
            });
            results.push({ status: response.status, body: await response.json() });
          }
          // Only tool results are recorded. The thread-scoped bearer never leaves memory.
          fs.writeFileSync(path.join(root, "mcp-fixture-results.json"), JSON.stringify(results));
          // Optionally settle the turn so the same thread can take another turn.
          if (plan.completeTurn) {
            notify("item/completed", {
              item: { type: "agentMessage", id: itemId, text: "REMOTE STREAM STARTED" },
            });
            notify("turn/completed", {
              turn: { id: turnId, status: "completed", items: [], error: null },
            });
            record({ kind: "completed", turnId, pid: process.pid });
          }
        })().catch(() =>
          fs.writeFileSync(
            path.join(root, "mcp-fixture-results.json"),
            JSON.stringify({ failed: true }),
          ),
        );
        return;
      }
      if (approval) {
        send({
          id: 9900,
          method: "item/commandExecution/requestApproval",
          params: {
            threadId,
            turnId,
            itemId: "fixture-command",
            command: "echo isolated-fixture",
            cwd: root,
          },
        });
        return;
      }
      let text = initialText;
      let connectorGapRecorded = false;
      ticker = setInterval(() => {
        if (!connectorGapRecorded && fs.existsSync(path.join(root, "connector-gap-fixture"))) {
          connectorGapRecorded = true;
          text += " — RECOVERED AFTER CONNECTOR RESTART";
          notify("item/agentMessage/delta", {
            itemId,
            delta: " — RECOVERED AFTER CONNECTOR RESTART",
          });
          record({ kind: "connector-gap", turnId, pid: process.pid });
        }
        if (
          !handoffSource &&
          !handoffContinuation &&
          !fs.existsSync(path.join(root, "finish-fixture-turn"))
        )
          return;
        clearInterval(ticker);
        const completion = handoffSource ? "" : " — COMPLETED WHILE CONTROLLER WAS STOPPED";
        if (completion) notify("item/agentMessage/delta", { itemId, delta: completion });
        notify("item/completed", {
          item: {
            type: "agentMessage",
            id: itemId,
            text: `${text}${completion}`,
          },
        });
        notify("turn/completed", {
          turn: { id: turnId, status: "completed", items: [], error: null },
        });
        record({ kind: "completed", turnId, pid: process.pid });
      }, 50);
    }, 30);
    return;
  }
  if (request.method === "turn/interrupt") {
    clearInterval(ticker);
    record({ kind: "interrupted", turnId });
    reply({});
    notify("turn/completed", {
      turn: { id: turnId, status: "interrupted", items: [], error: null },
    });
    return;
  }
  reply({});
});
