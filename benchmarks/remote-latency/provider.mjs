#!/usr/bin/env node
// A deterministic Codex app-server: `BENCH {"deltas":n,"intervalMs":n,"tools":n}` in the prompt
// scripts one turn. Each delta is `<index:epochMs>` so the client can time and order it.
import readline from "node:readline";

if (process.argv.includes("--version")) {
  console.log("codex-cli 0.134.0");
  process.exit(0);
}
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const model = {
  id: "gpt-6-astra",
  model: "gpt-6-astra",
  displayName: "Fixture",
  isDefault: true,
  supportedReasoningEfforts: [],
};
let threadId = "bench-thread";
let turnCount = 0;
let running;

function startTurn(prompt) {
  const turnId = `bench-${process.pid}-${++turnCount}`;
  const plan = {
    deltas: 1,
    intervalMs: 0,
    tools: 0,
    ...JSON.parse(/BENCH (\{[^}]*\})/.exec(prompt)?.[1] ?? "{}"),
  };
  const notify = (method, params) => send({ method, params: { threadId, turnId, ...params } });
  const itemId = `${turnId}-message`;
  let text = "";
  const finish = (status) => {
    clearInterval(running?.timer);
    running = undefined;
    notify("item/completed", { item: { type: "agentMessage", id: itemId, text } });
    notify("turn/completed", { turn: { id: turnId, status, items: [], error: null } });
  };
  setImmediate(() => {
    notify("turn/started", { turn: { id: turnId, status: "inProgress", items: [] } });
    for (let index = 0; index < plan.tools; index += 1) {
      const item = {
        type: "commandExecution",
        id: `${turnId}-tool-${index}`,
        command: `rg --line-number transport src/module-${index}`,
        cwd: "/workspace/project",
        status: "inProgress",
      };
      notify("item/started", { item });
      const aggregatedOutput = Array.from(
        { length: 40 },
        (_, line) => `src/module-${index}/file-${line}.ts:${line * 7}: transport cursor ${line}`,
      ).join("\n");
      notify("item/completed", {
        item: { ...item, status: "completed", exitCode: 0, durationMs: 12, aggregatedOutput },
      });
    }
    notify("item/started", { item: { type: "agentMessage", id: itemId, text: "" } });
    let index = 0;
    const emit = () => {
      const delta = `<${index}:${Date.now()}> `;
      text += delta;
      index += 1;
      notify("item/agentMessage/delta", { itemId, delta });
      if (index === plan.deltas) finish("completed");
    };
    running = { finish };
    if (plan.intervalMs === 0) while (index < plan.deltas) emit();
    else {
      emit();
      if (running) running.timer = setInterval(emit, plan.intervalMs);
    }
  });
  return turnId;
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (!request.method || request.id === undefined) return;
  const reply = (result) => send({ id: request.id, result });
  if (request.method === "account/read") return reply({ account: { type: "apiKey" } });
  if (request.method === "model/list") return reply({ data: [model], nextCursor: null });
  if (request.method.startsWith("thread/")) {
    threadId = request.params?.threadId ?? threadId;
    return reply({ thread: { id: threadId, cwd: request.params?.cwd, turns: [] } });
  }
  if (request.method === "turn/start") {
    const prompt = (request.params?.input ?? []).map((item) => item.text ?? "").join("\n");
    return reply({ turn: { id: startTurn(prompt) } });
  }
  if (request.method === "turn/interrupt") {
    reply({});
    running?.finish("interrupted");
    return;
  }
  reply({});
});
