import * as fs from "node:fs/promises";
import * as path from "node:path";

import { resolveWindowsTaskkillExecutable } from "./platformEnvironment.ts";
import { prepareProcess } from "./platformProcess.ts";
import { spawnProcess } from "./processRuntime.ts";

export const DURABLE_SHELL_OWNER_FILE = "owner.json";
export const DURABLE_SHELL_EXIT_FILE = "exit.json";
export const DURABLE_SHELL_CANCEL_FILE = "cancel";

// Keep the execution owner alive across a server restart. As with the
// parent-bound guardian, static source can run inside packaged Electron.
const supervisorSource = String.raw`
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const config = JSON.parse(process.argv.at(-1));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const inJob = name => path.join(config.directory, name);
function publish(name, record) {
  const temp = inJob(name + "." + process.pid + ".tmp");
  const file = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(file, JSON.stringify(record));
    fs.fsyncSync(file);
  } finally {
    fs.closeSync(file);
  }
  fs.renameSync(temp, inJob(name));
}
const wasCancelled = () => fs.existsSync(inJob(config.cancelFile));
const exits = config.exitFile;
function groupIsAlive(pid) {
  try {
    process.kill(-pid, 0);
    if (process.platform !== "linux") return true;
    // Adopted zombies are no longer executing and may remain in containers.
    for (const name of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      let stat;
      try { stat = fs.readFileSync("/proc/" + name + "/stat", "utf8"); }
      catch (error) { if (error.code === "ENOENT" || error.code === "ESRCH") continue; throw error; }
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[2]) === pid && fields[0] !== "Z" && fields[0] !== "X") return true;
    }
    return false;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}
function main() {
  publish(config.ownerFile, { pid: process.pid });
  if (wasCancelled() || Date.now() >= config.deadlineAt) {
    publish(exits, { status: wasCancelled() ? "interrupted" : "timed-out", exitCode: null });
    return;
  }
  const stdout = fs.openSync(inJob("stdout.log"), "w", 0o600);
  let stderr;
  let child;
  const ownGroup = process.platform !== "win32";
  try {
    stderr = fs.openSync(inJob("stderr.log"), "w", 0o600);
    child = spawn(config.plan.command, config.plan.args, {
      cwd: config.cwd,
      env,
      shell: false,
      detached: ownGroup,
      windowsHide: config.plan.windowsHide,
      windowsVerbatimArguments: config.plan.windowsVerbatimArguments,
      stdio: ["ignore", stdout, stderr],
    });
  } finally {
    fs.closeSync(stdout);
    if (stderr !== undefined) fs.closeSync(stderr);
  }
  let deadline, poll, stopDeadline, stopCheck, stopping, confirmedTreeStop, exited = false, finished = false;
  const finish = (record) => {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    clearInterval(poll);
    clearTimeout(stopDeadline);
    clearTimeout(stopCheck);
    publish(exits, record);
  };
  const complete = (code) => {
    if (stopping && confirmedTreeStop === undefined) return;
    if (stopping && ownGroup && confirmedTreeStop && groupIsAlive(child.pid)) {
      stopCheck = setTimeout(() => complete(code), 25);
      return;
    }
    if (stopping && !confirmedTreeStop) {
      finish({ status: "interrupted", exitCode: null, error: "The command's process-tree exit could not be confirmed." });
    } else {
      const status = stopping ?? (code === null ? "interrupted" : "exited");
      finish({ status, exitCode: status === "exited" ? code : null });
    }
  };
  function stop(status) {
    if (stopping || finished || exited || child.pid === undefined ||
        child.exitCode !== null || child.signalCode !== null) return;
    stopping = status;
    stopDeadline = setTimeout(() => {
      child.unref();
      finish({ status: "interrupted", exitCode: null, error: "The command's process-tree exit could not be confirmed." });
    }, 4_000);
    if (ownGroup) {
      try {
        process.kill(-child.pid, "SIGKILL");
        confirmedTreeStop = true;
      } catch (error) {
        confirmedTreeStop = error.code === "ESRCH";
        if (!confirmedTreeStop) child.kill("SIGKILL");
      }
      return;
    }
    // A Windows shell can own descendants. Address the tree only while this
    // supervisor still owns the live child, with the console kept hidden.
    execFile(config.treeStopExecutable, ["/pid", String(child.pid), "/T", "/F"], {
      windowsHide: true, timeout: 3000,
      env: { SystemRoot: env.SystemRoot, WINDIR: env.SystemRoot },
    }, error => {
      confirmedTreeStop = !error;
      if (exited) complete(null);
      else if (error && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    });
  }
  child.once("error", error => finish({ status: "spawn-failed", exitCode: null, error: error.message }));
  child.once("exit", code => {
    exited = true;
    complete(code);
  });
  deadline = setTimeout(() => stop("timed-out"), Math.max(0, config.deadlineAt - Date.now()));
  poll = setInterval(() => {
    if (wasCancelled()) stop("interrupted");
  }, 100);
}
try { main(); }
catch (error) { publish(exits, { status: "spawn-failed", exitCode: null, error: error.message }); }
`;

/** Observes an owner process; signalling stays with the actual child handle. */
export function isDurableShellSupervisorAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Launch an already approved shell program in a directory owned by one job. */
export async function startDurableShellProcess(input: {
  readonly directory: string;
  readonly cwd: string;
  readonly command: string;
  readonly deadlineAt: number;
  readonly env: NodeJS.ProcessEnv;
}): Promise<void> {
  const windows = process.platform === "win32";
  const script = path.join(input.directory, windows ? "program.cmd" : "program.sh");
  await fs.writeFile(script, windows ? `@echo off\r\n${input.command}\r\n` : input.command, {
    flag: "wx",
    mode: 0o600,
  });
  const plan = prepareProcess(windows ? script : "/bin/sh", windows ? [] : [script], {
    cwd: input.cwd,
    env: input.env,
  });
  const child = spawnProcess(
    process.execPath,
    [
      "--eval",
      supervisorSource,
      JSON.stringify({
        plan,
        directory: input.directory,
        cwd: input.cwd,
        deadlineAt: input.deadlineAt,
        ownerFile: DURABLE_SHELL_OWNER_FILE,
        exitFile: DURABLE_SHELL_EXIT_FILE,
        cancelFile: DURABLE_SHELL_CANCEL_FILE,
        treeStopExecutable: windows ? resolveWindowsTaskkillExecutable(input.env) : null,
      }),
    ],
    {
      cwd: input.directory,
      env: { ...input.env, ELECTRON_RUN_AS_NODE: "1" },
      detached: true,
      stdio: "ignore",
    },
  );
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => resolve());
  });
  child.unref();
}
