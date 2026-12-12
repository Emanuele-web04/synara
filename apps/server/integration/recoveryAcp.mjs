#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const folder = fileURLToPath(new URL(".", import.meta.url));
const marker = (name) => join(folder, name);
const record = (method, fields = {}) =>
  appendFileSync(
    marker("wire"),
    JSON.stringify({ time: Date.now(), pid: process.pid, method, ...fields }) + "\n",
  );
const stall = (name) => {
  if (existsSync(marker("watchTree"))) {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 65000)"], {
      stdio: "ignore",
    });
    record("fixture/descendant", { childPid: child.pid });
    child.unref();
  }
  writeFileSync(marker(name), String(process.pid));
};
const send = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const model = readFileSync(marker("model"), "utf8");
const models = { currentModelId: model, availableModels: [{ modelId: model, name: model }] };
let active;
function finish(cancelled) {
  if (!active) return;
  const { id, sessionId, key } = active;
  active = undefined;
  if (!cancelled)
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "done " + key },
        },
      },
    });
  send({ id, result: { stopReason: cancelled ? "cancelled" : "end_turn" } });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "session/prompt") {
    const text = params.prompt.map((part) => part.text ?? "").join("\n");
    const keys = [...text.matchAll(/EVAL_([a-z0-9_]+)/g)].map((m) => m[1]);
    const key = keys.at(-1);
    record(method, { key, keys, sessionId: params.sessionId });
    active = { id, key, sessionId: params.sessionId };
    if (key === "lost") process.exit(17);
    if (key === "wait") {
      const timer = setInterval(() => {
        if (!active || existsSync(marker("release"))) {
          clearInterval(timer);
          finish(false);
        }
      }, 50);
    } else if (key !== "cancel") finish(false);
    continue;
  }
  record(method);
  if (method === "initialize") {
    send({
      id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] },
    });
  } else if (method === "session/new" || method === "session/load" || method === "session/resume") {
    if (
      method === "session/new" &&
      existsSync(marker("rejectTwice")) &&
      !existsSync(marker("second"))
    ) {
      writeFileSync(marker(existsSync(marker("first")) ? "second" : "first"), String(process.pid));
      send({ id, error: { code: -32603, message: "synthetic pre-prompt rejection" } });
      continue;
    }
    if (method === "session/new" && existsSync(marker("stall")) && !existsSync(marker("stalled"))) {
      stall("stalled");
      continue;
    }
    if (
      method === "session/new" &&
      existsSync(marker("stallAgain")) &&
      !existsSync(marker("stalledAgain"))
    ) {
      stall("stalledAgain");
      continue;
    }
    send({ id, result: { sessionId: params.sessionId ?? "local-" + process.pid, models } });
  } else if (method === "session/cancel") {
    finish(true);
  } else if (id !== undefined) send({ id, result: {} });
}
