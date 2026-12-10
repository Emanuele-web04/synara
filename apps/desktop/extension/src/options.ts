// FILE: extension/src/options.ts
// Purpose: The extension's own settings page: connection state, pairing code entry
//          and the explanation of what the extension is allowed to do.
// Layer: Synara Browser extension

interface StatusReply {
  readonly connected: boolean;
  readonly port: number;
  readonly paired: boolean;
  readonly pairingError: string;
  readonly agentTabs: readonly number[];
  readonly version: string;
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element ${id}`);
  return found as T;
}

const dot = element<HTMLSpanElement>("dot");
const state = element<HTMLSpanElement>("state");
const portCell = element<HTMLElement>("port");
const versionCell = element<HTMLElement>("version");
const tabsCell = element<HTMLElement>("tabs");
const error = element<HTMLParagraphElement>("error");
const code = element<HTMLInputElement>("code");
const relayPort = element<HTMLInputElement>("relayPort");
let validationError = "";

async function readStatus(): Promise<StatusReply | undefined> {
  try {
    return (await chrome.runtime.sendMessage({ type: "synara.status" })) as StatusReply;
  } catch {
    return undefined;
  }
}

function render(reply: StatusReply | undefined): void {
  if (!reply) {
    dot.className = "dot";
    state.textContent = "Extension not running";
    error.textContent = validationError;
    return;
  }
  dot.className = `dot ${reply.connected ? "on" : reply.paired ? "wait" : ""}`;
  state.textContent = reply.connected
    ? "Connected to Synara"
    : reply.paired
      ? "Paired, waiting for Synara"
      : "Not paired";
  portCell.textContent = String(reply.port);
  versionCell.textContent = reply.version;
  tabsCell.textContent = reply.agentTabs.length === 0 ? "None" : String(reply.agentTabs.length);
  error.textContent = validationError || (!reply.connected ? reply.pairingError : "");
  if (document.activeElement !== relayPort) relayPort.value = String(reply.port);
}

async function refresh(): Promise<void> {
  render(await readStatus());
}

code.addEventListener("input", () => {
  validationError = "";
  error.textContent = "";
});
relayPort.addEventListener("input", () => {
  validationError = "";
  error.textContent = "";
});

element<HTMLButtonElement>("pair").addEventListener("click", async () => {
  validationError = "";
  error.textContent = "";
  const typed = code.value.trim();
  if (!/^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(typed)) {
    validationError = "A pairing code is eight characters, like ABCD-EFGH.";
    error.textContent = validationError;
    return;
  }
  const typedPort = relayPort.value.trim();
  const port = typedPort === "" ? Number.NaN : Number.parseInt(typedPort, 10);
  if (typedPort !== "" && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
    validationError = "Use a relay port from 1024 through 65535.";
    error.textContent = validationError;
    return;
  }
  await chrome.runtime.sendMessage({
    type: "synara.pair",
    code: typed,
    ...(Number.isInteger(port) ? { port } : {}),
  });
  code.value = "";
  await new Promise((resolve) => setTimeout(resolve, 900));
  await refresh();
});

element<HTMLButtonElement>("unpair").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "synara.unpair" });
  await refresh();
});

element<HTMLButtonElement>("reconnect").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "synara.reconnect" });
  await new Promise((resolve) => setTimeout(resolve, 600));
  await refresh();
});

void refresh();
setInterval(() => void refresh(), 2_000);
