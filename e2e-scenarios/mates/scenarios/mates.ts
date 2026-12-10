// The SynMate scenario fixture: what e2e cannot know about Synara.
//
//   mates.script({ rules })   tells the fake agent what every mate does next
//   mates.log()               what the fake agent saw and did (prompts, tool calls, results)
//   mates.rpc(method, input)  calls a `mates.*` / `orchestration.*` RPC through the page
//   mates.mate({ name })       creates a mate on the fake engine
//   mates.open(mate)           opens the Mates page on a mate, in-app
//
// Every mate runs on the fake Grok engine, so no model is ever called.
import * as nodeCrypto from "node:crypto";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";

import { test as base, type Browser } from "@e2e-dev/web";
import { expect, type Locator } from "e2e";

import type { Script } from "../fake-agent/fakeAcpAgent.ts";
import {
  ENGINE,
  mateDraft,
  loadApp,
  navigate,
  readLogAt,
  rpc as rpcIn,
  skipFirstRunSheets,
  sleep,
} from "../page.ts";
import { RUN_DIR, runPaths } from "../paths.ts";

export { ENGINE, sleep };

/** How a report for delegated work opens in the prompt of the mate that asked. */
export const REPORT = "Mates report for work you delegated";

export interface Mate {
  readonly id: string;
  readonly name: string;
  readonly threadId: string;
  readonly kind: "main" | "custom";
  readonly status: string;
  readonly autonomy: "auto" | "ask";
  readonly revision: number;
}

export interface LogEntry {
  readonly t: string;
  readonly event: string;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly text?: string;
  readonly tool?: string;
  readonly args?: unknown;
  readonly failed?: boolean;
  readonly result?: unknown;
  readonly rule?: number;
}

export interface Mates {
  readonly projectId: string;
  readonly main: Mate;
  script(script: Script): void;
  log(): LogEntry[];
  waitForLog(
    predicate: (entry: LogEntry) => boolean,
    options?: { timeoutMs?: number; count?: number },
  ): Promise<LogEntry[]>;
  rpc<T = unknown>(method: string, input?: unknown): Promise<T>;
  mate(input: {
    name: string;
    role?: string;
    autonomy?: "auto" | "ask";
    pinned?: boolean;
  }): Promise<Mate>;
  mates(): Promise<{ mates: Mate[]; delegations: unknown[]; tasks: unknown[]; settings: unknown }>;
  open(mate?: Mate): Promise<void>;
  send(text: string): Promise<void>;
}

/**
 * The fixture for a run whose app keeps its state under `paths` (see paths.ts): the default run,
 * or another flavor's run (`CANARY`, `OLD_HOST`).
 */
export const makeMatesTest = (paths: ReturnType<typeof runPaths>) => {
  const { DEMO_REPO, STATE_DIR, WORKTREES_DIR } = paths;
  const SCRIPT_PATH = nodePath.join(STATE_DIR, "script.json");
  const LOG_PATH = nodePath.join(STATE_DIR, "log.ndjson");
  const PROJECT_PATH = nodePath.join(STATE_DIR, "project.json");
  const readLog = () => readLogAt<LogEntry>(LOG_PATH);
  return base.extend<{ mates: Mates }>({
    mates: async ({ app, browser, screen }, use) => {
      // First-run sheets are keyed by the installation's worktrees folder.
      await skipFirstRunSheets(browser, WORKTREES_DIR);
      nodeFs.mkdirSync(STATE_DIR, { recursive: true });
      // Keep the previous test's log next to it for debugging; every test starts a fresh one.
      if (nodeFs.existsSync(LOG_PATH)) {
        nodeFs.renameSync(LOG_PATH, nodePath.join(STATE_DIR, `log-${Date.now()}.ndjson`));
      }
      nodeFs.writeFileSync(
        SCRIPT_PATH,
        JSON.stringify({ rules: [], fallback: [{ say: "SILENT" }] }),
      );

      await loadApp(app, browser);
      // "/" restores the last route or opens a fresh chat, asynchronously. A test that navigates
      // before that lands gets pulled back off its page by the late redirect (an app race on
      // main: RestoreOrCreateChatRoute does not cancel a fresh chat already being created).
      await expect
        .poll(() => browser.evaluate(() => location.pathname), { timeout: 30_000 })
        .toMatch(/^\/.+/);

      const rpc = <T>(method: string, input: unknown = {}) =>
        rpcIn(browser, method, input) as Promise<T>;

      // The server's cwd no longer becomes a project, so register the demo repository once per run.
      let projectId: string;
      try {
        projectId = JSON.parse(nodeFs.readFileSync(PROJECT_PATH, "utf8")).projectId;
      } catch {
        projectId = nodeCrypto.randomUUID();
        await rpc("orchestration.dispatchCommand", {
          type: "project.create",
          commandId: nodeCrypto.randomUUID(),
          projectId,
          kind: "project",
          title: "demo-app",
          workspaceRoot: DEMO_REPO,
          createdAt: new Date().toISOString(),
        });
        nodeFs.writeFileSync(PROJECT_PATH, JSON.stringify({ projectId }));
      }

      // No engine passed: with Codex and Claude disabled, SynMate must pick the one provider that
      // can run here (the fake Grok), as the page itself does on mount.
      const main = await rpc<Mate & { modelSelection: { provider: string } }>(
        "mates.ensureMain",
        {},
      );
      expect(main.modelSelection.provider).toBe("grok");

      const mates: Mates = {
        projectId,
        main,
        script(script) {
          nodeFs.writeFileSync(SCRIPT_PATH, JSON.stringify(script, null, 2));
        },
        log: readLog,
        async waitForLog(predicate, options = {}) {
          const deadline = Date.now() + (options.timeoutMs ?? 30_000);
          const count = options.count ?? 1;
          for (;;) {
            const found = readLog().filter(predicate);
            if (found.length >= count) return found;
            if (Date.now() > deadline) {
              throw new Error(
                `fake agent log never showed ${count} matching entr${count === 1 ? "y" : "ies"}; ` +
                  `last entries: ${JSON.stringify(
                    readLog()
                      .slice(-8)
                      .map((entry) => ({ ...entry, text: entry.text?.slice(-300) })),
                  )}`,
              );
            }
            await sleep(250);
          }
        },
        rpc,
        async mate(input) {
          return rpc<Mate>("mates.create", {
            requestId: `scenario-${input.name}-${nodeCrypto.randomUUID()}`,
            ...mateDraft(input.name, input.role ?? `${input.name} work`),
            taskModelSelection: ENGINE,
            autonomy: input.autonomy ?? "auto",
            ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
          });
        },
        mates: () => rpc("mates.list"),
        async open(mate) {
          const target = mate && mate.kind !== "main" ? `/mates?mate=${mate.id}` : "/mates";
          await navigate(browser, target);
          // The Mates page's own composer: the chat home has one too, so any composer would
          // let a test type into home when the navigation has not landed.
          await expect(browser.locator('.mates-shell [data-testid="composer-editor"]')).toBeVisible(
            {
              timeout: 30_000,
            },
          );
        },
        async send(text) {
          const composer = screen.getByTestId("composer-editor");
          // The editor is read-only while a turn connects, such as the report turn a finished
          // hand-off starts.
          await expect(composer).toHaveAttribute("contenteditable", "true", { timeout: 30_000 });
          await composer.tap();
          await composer.pressSequentially(text);
          await browser.keyboard.press("Enter");
        },
      };
      await use(mates);
    },
  });
};

export const test = makeMatesTest(runPaths(RUN_DIR));

export { expect };

/**
 * Opens the card a hand-off line opens and returns it. The line ("→ Asked QA", "Message from
 * SynMate") names only a bad ending ("· Failed", "· Stopped"): where the hand-off stands (its
 * status chip), the brief in full, Stop and Open are on this card, in a popover.
 */
export async function openHandoffCard(browser: Browser, line: Locator): Promise<Locator> {
  await line.getByRole("button", /^(Asked|Message from) /).tap();
  const card = browser.locator(".handoff-popup .handoff-card");
  await expect(card).toBeVisible();
  return card;
}

/** Closes the open hand-off card (Escape dismisses the popover). */
export async function closeHandoffCard(browser: Browser): Promise<void> {
  await browser.keyboard.press("Escape");
  await expect(browser.locator(".handoff-popup .handoff-card")).not.toBeVisible();
}

/**
 * What a hand-off's card says now (opened, read and closed again), for `expect.poll` on a state
 * the line itself does not show.
 */
export async function readHandoffCard(browser: Browser, line: Locator): Promise<string> {
  const card = await openHandoffCard(browser, line);
  const text = (await card.textContent()) ?? "";
  await closeHandoffCard(browser);
  return text;
}
