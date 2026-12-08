// FILE: extension/src/options.ts
// Purpose: The extension's own settings page: connection state, pairing code entry
//          and the explanation of what the extension is allowed to do.
// Layer: Synara Browser extension

interface StatusReply {
  readonly connected: boolean;
  readonly port: number;
  readonly paired: boolean;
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
  if (document.activeElement !== relayPort) relayPort.value = String(reply.port);
}

async function refresh(): Promise<void> {
  render(await readStatus());
}

element<HTMLButtonElement>("pair").addEventListener("click", async () => {
  error.textContent = "";
  const typed = code.value.trim();
  if (!/^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(typed)) {
    error.textContent = "A pairing code is eight characters, like ABCD-EFGH.";
    return;
  }
  const port = Number.parseInt(relayPort.value, 10);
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
