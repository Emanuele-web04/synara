#!/usr/bin/env node
import path from "node:path";
import readline from "node:readline";

if (process.argv.includes("--version")) {
  console.log("codex-cli 0.134.0");
  process.exit(0);
}

if (!process.argv.includes("app-server")) process.exit(1);

const DELTA_INTERVAL_MS = 25;
const SECTIONS = 14;
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let threadId = "bench-thread";
let turnId;
let interrupted = false;
const notify = (method, params) => send({ method, params: { threadId, turnId, ...params } });

const words =
  "stream buffer reader commits the next segment before the writer releases its lease and the scheduler records each retry with a bounded delay".split(
    " ",
  );
const paragraph = (seed, count) =>
  Array.from({ length: count }, (_, index) => words[(seed * 7 + index * 3) % words.length]).join(
    " ",
  );
const section = (index) =>
  [
    `## Section ${index + 1}\n\n${paragraph(index, 60)}.\n\n- ${paragraph(index + 1, 12)}\n- ${paragraph(index + 2, 12)}\n\n`,
    `| Metric | Before | After |\n| --- | --- | --- |\n| latency ${index} | ${index * 3} ms | ${index} ms |\n\n`,
    `\`\`\`ts\n${Array.from({ length: 14 }, (_, line) => `export const value${index}_${line} = compute(${line}, "${paragraph(line, 4)}");`).join("\n")}\n\`\`\`\n\n`,
  ].join("");

async function runTurn() {
  notify("turn/started", { turn: { id: turnId, status: "inProgress", items: [] } });
  for (let index = 0; index < SECTIONS && !interrupted; index += 1) {
    const commandId = `${turnId}-command-${index}`;
    const command = {
      type: "commandExecution",
      id: commandId,
      command: `rg -n value${index} src`,
      cwd: process.cwd(),
    };
    notify("item/started", { item: { ...command, status: "inProgress" } });
    const output = Array.from(
      { length: 160 },
      (_, line) => `src/file${line}.ts:${line}: ${paragraph(line + index, 10)}`,
    ).join("\n");
    notify("item/commandExecution/outputDelta", { itemId: commandId, delta: output });
    notify("item/completed", {
      item: {
        ...command,
        status: "completed",
        exitCode: 0,
        durationMs: 40,
        aggregatedOutput: output,
      },
    });
    const itemId = `${turnId}-message-${index}`;
    const text = section(index);
    notify("item/started", { item: { type: "agentMessage", id: itemId, text: "" } });
    for (let offset = 0; offset < text.length && !interrupted; offset += 36) {
      notify("item/agentMessage/delta", { itemId, delta: text.slice(offset, offset + 36) });
      await sleep(DELTA_INTERVAL_MS);
    }
    notify("item/completed", { item: { type: "agentMessage", id: itemId, text } });
  }
  notify("turn/completed", {
    turn: { id: turnId, status: interrupted ? "interrupted" : "completed", items: [], error: null },
  });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (!request.method || request.id === undefined) return;
  const reply = (result) => send({ id: request.id, result });
  switch (request.method) {
    case "initialize":
      return reply({
        userAgent: "synara-bench/1.0.0",
        codexHome: path.join(process.env.HOME, "codex-home"),
        platformFamily: "unix",
        platformOs: "macos",
      });
    case "account/read":
      return reply({ account: { type: "apiKey" } });
    case "model/list":
      return reply({
        data: [
          {
            id: "gpt-6-astra",
            model: "gpt-6-astra",
            displayName: "Bench",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        nextCursor: null,
      });
    case "thread/start":
    case "thread/resume":
      threadId = request.params?.threadId ?? `bench-thread-${process.pid}`;
      return reply({ thread: { id: threadId, cwd: request.params?.cwd, turns: [] } });
    case "turn/start":
      turnId = `bench-turn-${Date.now()}-${process.pid}`;
      interrupted = false;
      reply({ turn: { id: turnId } });
      return void runTurn();
    case "turn/interrupt":
      interrupted = true;
      return reply({});
    default:
      return send({
        id: request.id,
        error: { code: -32601, message: `Method not found: ${request.method}` },
      });
  }
});
