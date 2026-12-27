// Loaded with `electron -r`: keeps the measured window from taking focus and gives the backend an inspector.
const childProcess = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const { app, BrowserWindow } = require("electron");

const backendInspectPort = process.env.BENCH_BACKEND_INSPECT_PORT;
delete process.env.BENCH_BACKEND_INSPECT_PORT;

const spawn = childProcess.spawn;
childProcess.spawn = function benchSpawn(...call) {
  const [command, args, options] = call;
  if (backendInspectPort && options?.env?.SYNARA_SERVER_ENTRY && Array.isArray(args)) {
    return spawn.call(
      this,
      command,
      [`--inspect=127.0.0.1:${backendInspectPort}`, ...args],
      options,
    );
  }
  return Reflect.apply(spawn, this, call);
};
syncBuiltinESMExports();

if (process.platform === "darwin") app.setActivationPolicy("accessory");
app.focus = () => {};
BrowserWindow.prototype.show = function show() {
  this.showInactive();
};
BrowserWindow.prototype.focus = function focus() {};
