import { setTimeout as delay } from "node:timers/promises";
import { elementContext, evaluate, type CdpLink } from "./cdp.ts";
import { recordTab, saveArtifact } from "./media.ts";
import type { Capability } from "./permissions.ts";
import type { ExtensionLink } from "./link.ts";

export const permissionByTool = new Map<string, Capability>([
  ["synara_browser_popup", "popup"],
  ["synara_browser_eval", "scripts"],
  ["synara_browser_console", "console"],
  ["synara_browser_recording", "record"],
  ["synara_browser_demonstrate", "demonstrate"],
  ["synara_browser_webmcp", "webmcp"],
  ["synara_browser_pdf", "pdf"],
  ["synara_browser_emulate", "emulate"],
]);

type Args = Record<string, unknown>;

async function emulate(cdp: CdpLink, tabId: number, args: Args) {
  const commands: [string, Args][] = [];
  const {
    width,
    height,
    theme,
    network,
    latitude,
    longitude,
    scale = 1,
    mobile = false,
    timezone,
    locale,
  } = args;
  const reset = args.reset === true;
  if (reset)
    commands.push(
      ["Emulation.clearDeviceMetricsOverride", {}],
      ["Emulation.clearGeolocationOverride", {}],
    );
  else if (width !== undefined || height !== undefined) {
    if (
      ![width, height].every(
        (n) => typeof n === "number" && Number.isInteger(n) && n >= 100 && n <= 4096,
      ) ||
      ![1, 2, 3].includes(Number(scale)) ||
      typeof mobile !== "boolean" ||
      Number(width) * Number(height) * Number(scale) ** 2 > 16_777_216
    )
      throw new Error("Invalid viewport.");
    commands.push([
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor: scale, mobile },
    ]);
  }
  if (!reset && (latitude !== undefined || longitude !== undefined)) {
    if (
      typeof latitude !== "number" ||
      typeof longitude !== "number" ||
      !(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)
    )
      throw new Error("Invalid coordinates.");
    commands.push(["Emulation.setGeolocationOverride", { latitude, longitude, accuracy: 10 }]);
  }
  if (reset || theme === "light" || theme === "dark")
    commands.push([
      "Emulation.setEmulatedMedia",
      { features: reset ? [] : [{ name: "prefers-color-scheme", value: theme }] },
    ]);
  if (reset || typeof timezone === "string")
    commands.push(["Emulation.setTimezoneOverride", { timezoneId: reset ? "" : timezone }]);
  if (reset || typeof locale === "string")
    commands.push(["Emulation.setLocaleOverride", { locale: reset ? "" : locale }]);
  if (reset || network !== undefined) {
    const slow = !reset && network === "slow";
    commands.push([
      "Network.emulateNetworkConditions",
      {
        offline: !reset && network === "offline",
        latency: slow ? 200 : 0,
        downloadThroughput: slow ? 200000 : -1,
        uploadThroughput: slow ? 75000 : -1,
      },
    ]);
  }
  if (!commands.length) throw new Error("Specify overrides or reset.");
  for (const [method, params] of commands) await cdp.sendCdp(tabId, method, params);
  return { applied: commands.map(([method]) => method) };
}

// Never reuse the agent's isolated control world for user-supplied expressions.
// Bind each command to a specific document and turn off synthetic user activation.
async function pageTool(cdp: CdpLink, tabId: number, origin: string, args: Args, webmcp: boolean) {
  const { frameTree } = await cdp.sendCdp<{ frameTree: { frame: { id: string } } }>(
    tabId,
    "Page.getFrameTree",
  );
  const { executionContextId } = await cdp.sendCdp<{ executionContextId: number }>(
    tabId,
    "Page.createIsolatedWorld",
    { frameId: frameTree.frame.id, worldName: "synara-expression" },
  );
  if (!Number.isInteger(executionContextId)) throw new Error("Page context unavailable.");
  const { expression, name, input = {} } = args;
  if (
    !webmcp &&
    (typeof expression !== "string" || !expression.trim() || expression.length > 32000)
  )
    throw new Error("Supply a JavaScript expression up to 32000 characters.");
  // Website polyfills live only in the page's own world. Only the fixed
  // discovery/call adapter runs there. Page expressions always stay isolated.
  const script = webmcp
    ? `(async()=>{
      const context=document.modelContext??navigator.modelContext;
      const api=context?.getTools||context?.listTools?context:navigator.modelContextTesting;
      const name=${JSON.stringify(name ?? null)};
      const encoded=${JSON.stringify(JSON.stringify(input))};
      const list=await (api?.getTools?.()??api?.listTools?.()??[]);
      const tools=list.filter(tool=>!tool.window||tool.window===window);
      if(!name)return {tools:tools.slice(0,100).map(tool=>({
        name:tool.name,title:tool.title,description:tool.description,inputSchema:tool.inputSchema,annotations:tool.annotations
      }))};
      const selected=tools.find(tool=>tool.name===name);
      if(!selected)throw new Error("No such tool");
      if(api.invokeTool)return await api.invokeTool(name,JSON.parse(encoded));
      if(api.getTools)return await api.executeTool(selected,JSON.parse(encoded));
      return await api.executeTool(name,encoded);
    })()`
    : String(expression);
  const response = await cdp.sendCdp<{ result?: { value?: unknown }; exceptionDetails?: unknown }>(
    tabId,
    "Runtime.evaluate",
    {
      ...(webmcp ? {} : { contextId: executionContextId }),
      expression: `location.origin===${JSON.stringify(origin)} ? (\n${script}\n) : undefined`,
      timeout: 5000,
      userGesture: false,
      awaitPromise: true,
      returnByValue: true,
    },
  );
  if (response.exceptionDetails)
    throw new Error("The page operation failed. Verify the page before retrying.");
  const result = response.result?.value ?? null;
  if (JSON.stringify(result).length > 100000) throw new Error("Return a smaller result.");
  return { result };
}

export async function performAdvanced(input: {
  cdp: CdpLink;
  link: ExtensionLink;
  tabId: number;
  origin: string;
  args: Args;
  capability: Capability;
  signal: AbortSignal;
  workspaceRoot: string | undefined;
  verify: () => Promise<void>;
}) {
  const { cdp, link, tabId, origin, args, capability, workspaceRoot, signal, verify } = input;
  const seconds = args.seconds ?? 5;
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > 30)
    throw new Error("Choose a duration from 1 to 30 seconds.");
  if (capability === "emulate") return await emulate(cdp, tabId, args);
  if (capability === "record") {
    const { data, frames, dimensions } = await recordTab(cdp, tabId, seconds, signal);
    await verify();
    return { ...(await saveArtifact(workspaceRoot, "webm", data, signal)), frames, dimensions };
  }
  const contextId = await elementContext(cdp, tabId);
  const checkDocument = async () => {
    const safe = await evaluate<boolean>(
      cdp,
      tabId,
      `(()=>{
     if(location.origin!==${JSON.stringify(origin)})return false;
     const roots=[document];
     for(const root of roots){
       for(const node of root.querySelectorAll("*")){
         if(node.shadowRoot)roots.push(node.shadowRoot);
         if(node.matches("input[type=password],input[type=file],iframe,frame,object,embed")||
            /(?:^|\\s)(?:one-time-code|current-password|new-password|cc-\\S+)(?:\\s|$)/i.test(node.getAttribute("autocomplete")))return false;
       }
     }
     return true;
   })()`,
      { contextId },
    );
    if (!safe) throw new Error("Protected field or embedded document. Use handoff.");
  };
  await checkDocument();
  if (capability === "pdf") {
    const { data } = await cdp.sendCdp<{ data: string }>(tabId, "Page.printToPDF", {
      landscape: args.landscape === true,
      printBackground: true,
    });
    await checkDocument();
    await verify();
    return await saveArtifact(workspaceRoot, "pdf", Buffer.from(data, "base64"), signal);
  }
  if (capability === "webmcp" || capability === "scripts") {
    const result = await pageTool(cdp, tabId, origin, args, capability === "webmcp");
    await checkDocument();
    return result;
  }
  if (!link.profile.capabilities.has("observe"))
    throw new Error("Reload the updated extension first.");
  const { id } = await link.call<{ id: string }>("observe.start", {
    tabId,
    capability,
    origin,
    seconds,
  });
  try {
    await delay(seconds * 1000, undefined, { signal });
    await checkDocument();
    return await link.call("observe.read", { tabId, id });
  } finally {
    await link.call("observe.stop", { tabId, id }).catch(() => undefined);
  }
}
