// FILE: browserExtension/parity.test.ts
// Purpose: The parity harness. The same five scripted flows go through the extension
//          adapter here and are compared with the in-app adapter's declared
//          vocabulary: identical allow/deny decisions, the same CDP methods in the
//          same order, and every difference between the two transports stated
//          rather than skipped.
//
//          The extension half runs the real controller, relay and worker protocol.
//          The in-app half is checked against `@synara/shared/browserAutomationCatalogue`,
//          which is the catalogue the in-app host itself is built from, so the verb
//          for every step exists before the flow claims it. Running the in-app host
//          end to end needs Electron and the betterwright worker, which the unit
//          lane does not have; that lane is the one remaining gap, named in the PR.
// Layer: Desktop browser extension relay (parity)

import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { BROWSER_TOOL_DEFINITIONS_BY_NAME } from "@synara/shared/browserAutomationCatalogue";
import { afterEach, describe, expect, it } from "vitest";

import { BrowserExtensionController } from "./controller.ts";
import { PARITY_FLOWS, PARITY_OPS, type ParityFlow, type ParityStep } from "./parity/flows.ts";
import { BrowserExtensionRelay } from "./relay.ts";
import { FakeBrowser } from "./testing/fakeBrowser.ts";

const TEST_TIMEOUT_MS = 30_000;

const runtime = {
  relays: [] as BrowserExtensionRelay[],
  controllers: [] as BrowserExtensionController[],
  browsers: [] as FakeBrowser[],
  directories: [] as string[],
};

async function start(): Promise<{
  controller: BrowserExtensionController;
  browser: FakeBrowser;
  workspace: string;
  outside: string;
}> {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-parity-"));
  runtime.directories.push(directory);
  const workspace = Path.join(directory, "workspace");
  const outside = Path.join(directory, "elsewhere");
  FS.mkdirSync(Path.join(workspace, "downloads"), { recursive: true });
  FS.mkdirSync(outside, { recursive: true });
  FS.writeFileSync(Path.join(workspace, "brief.txt"), "brief");
  FS.writeFileSync(Path.join(outside, "secret.txt"), "secret");

  const relay = new BrowserExtensionRelay({ dataDir: directory, port: 0 });
  const port = await relay.start();
  runtime.relays.push(relay);
  const controller = new BrowserExtensionController(relay);
  runtime.controllers.push(controller);
  const minted = await relay.mintPairingCode();
  const browser = new FakeBrowser({ profileId: "profile-parity", port, code: minted.code });
  runtime.browsers.push(browser);
  await browser.start();
  await browser.waitForAuthentication();
  return { controller, browser, workspace, outside };
}

afterEach(async () => {
  for (const controller of runtime.controllers.splice(0)) controller.dispose();
  for (const browser of runtime.browsers.splice(0)) browser.close();
  for (const relay of runtime.relays.splice(0)) await relay.stop();
  for (const directory of runtime.directories.splice(0))
    FS.rmSync(directory, { recursive: true, force: true });
});

interface Outcome {
  readonly op: ParityStep["op"];
  readonly decision: "allow" | "deny";
  readonly reason: string;
  readonly cdp: readonly string[];
}

function cdpMethods(browser: FakeBrowser, from: number): string[] {
  return browser.commands
    .slice(from)
    .filter((command) => command.method === "debugger.sendCommand")
    .map((command) => String(command.params.method ?? ""));
}

/** The methods a flow is about, so unrelated setup commands do not decide parity. */
const INTERESTING = new Set([
  "Page.navigate",
  "Page.navigateToHistoryEntry",
  "Runtime.evaluate",
  "Input.insertText",
  "Input.dispatchKeyEvent",
  "Input.dispatchMouseEvent",
  "Page.setFileInputFiles",
  "Page.captureScreenshot",
]);

function interesting(cdp: readonly string[]): string[] {
  return cdp.filter((method) => INTERESTING.has(method));
}

function isOrderedSubset(expected: readonly string[], actual: readonly string[]): boolean {
  let index = 0;
  for (const method of actual) {
    if (method === expected[index]) index += 1;
    if (index === expected.length) return true;
  }
  return index === expected.length;
}

async function runStep(
  controller: BrowserExtensionController,
  browser: FakeBrowser,
  step: ParityStep,
  state: { tabId: number; workspace: string; outside: string },
): Promise<Outcome> {
  const threadId = "thread-parity";
  const context = { threadId, workspaceRoot: state.workspace };
  const mark = browser.commands.length;
  const allowed = (): Outcome => ({
    op: step.op,
    decision: "allow",
    reason: "",
    cdp: cdpMethods(browser, mark),
  });
  const denied = (reason: string): Outcome => ({
    op: step.op,
    decision: "deny",
    reason,
    cdp: cdpMethods(browser, mark),
  });
  try {
    if (step.op === "open") {
      const opened = await controller.open({ url: "https://example.test/form" }, context);
      state.tabId = opened.tabId;
      return allowed();
    }
    if (step.op === "read") {
      await controller.read({ tabId: state.tabId }, context);
      return allowed();
    }
    if (step.op === "type") {
      await controller.type(
        { tabId: state.tabId, selector: "#email", text: "me@example.test" },
        context,
      );
      return allowed();
    }
    if (step.op === "click") {
      await controller.click({ tabId: state.tabId, text: "Submit" }, context);
      return allowed();
    }
    if (step.op === "upload") {
      const path =
        step.denied === "outside-workspace"
          ? Path.join(state.outside, "secret.txt")
          : Path.join(state.workspace, "brief.txt");
      await controller.upload({ tabId: state.tabId, selector: "#attach", paths: [path] }, context);
      return allowed();
    }
    if (step.op === "network") {
      browser.requests.push({
        method: "POST",
        url: "https://example.test/api?token=redacted",
        status: 500,
        durationMs: 21,
      });
      await controller.network({ tabId: state.tabId, failedOnly: true }, context);
      return allowed();
    }
    if (step.op === "handoff") {
      await controller.handoff({ tabId: state.tabId, wait: false }, context);
      return allowed();
    }
    await controller.screenshot({ tabId: state.tabId }, context);
    return allowed();
  } catch (error) {
    return denied(error instanceof Error ? error.message : String(error));
  }
}

async function runFlow(flow: ParityFlow): Promise<readonly Outcome[]> {
  const { controller, browser, workspace, outside } = await start();
  const state = { tabId: 0, workspace, outside };
  const outcomes: Outcome[] = [];
  for (const step of flow.steps) outcomes.push(await runStep(controller, browser, step, state));
  return outcomes;
}

describe("browser adapter parity", () => {
  it("both adapters drive the same verb for every step", () => {
    for (const flow of PARITY_FLOWS) {
      for (const step of flow.steps) {
        expect(step.inApp, `${flow.name}/${step.op}`).toBe(PARITY_OPS[step.op]);
        // The in-app half is built from this catalogue: a step may not name a
        // verb the in-app host does not offer.
        expect(BROWSER_TOOL_DEFINITIONS_BY_NAME[step.inApp], step.inApp).toBeDefined();
      }
    }
  });

  for (const flow of PARITY_FLOWS) {
    it(
      `${flow.name}: same decisions and the same CDP order`,
      async () => {
        const outcomes = await runFlow(flow);
        expect(outcomes).toHaveLength(flow.steps.length);
        flow.steps.forEach((step, index) => {
          const outcome = outcomes[index]!;
          if (step.denied === undefined) {
            expect(
              { op: outcome.op, decision: outcome.decision },
              `${flow.name}: ${step.intent}`,
            ).toEqual({ op: step.op, decision: "allow" });
            return;
          }
          expect(outcome.decision, `${flow.name}: ${step.intent}`).toBe("deny");
          // A refused step never crosses the transport: that is what makes the
          // decision the same in both adapters.
          expect(interesting(outcome.cdp), `${flow.name}: ${step.intent}`).toEqual([]);
          if (step.denied === "outside-workspace")
            expect(outcome.reason).toMatch(/outside this thread's workspace/);
          if (step.denied === "handoff") expect(outcome.reason).toMatch(/with the person|Continue/);
        });

        const cdp = interesting(outcomes.flatMap((outcome) => outcome.cdp));
        expect(
          isOrderedSubset(flow.cdp, cdp),
          `${flow.name}: expected ${flow.cdp.join(" → ")} in ${cdp.join(" → ")}`,
        ).toBe(true);
        // Every flow states where the two transports genuinely differ.
        expect(flow.differences.length).toBeGreaterThan(0);
        for (const difference of flow.differences) expect(difference.length).toBeGreaterThan(20);
      },
      TEST_TIMEOUT_MS,
    );
  }
});
