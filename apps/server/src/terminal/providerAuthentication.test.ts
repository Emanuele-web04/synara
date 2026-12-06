// Authentication launch proof uses disposable CLI fixtures; it never signs in to real providers.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { Effect, Layer } from "effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS, type ProviderKind, type ServerSettings } from "@synara/contracts";
import { applyServerSettingsPatch } from "@synara/shared/serverSettings";
import {
  providerStartOptionsFromInstance,
  deriveProviderInstances,
} from "@synara/shared/providerInstances";
import { afterEach, expect, it } from "vitest";
import { ServerSettingsService } from "../serverSettings";
import { getDevinApiKeyEnv } from "../provider/acp/DevinAcpSupport";
import { PtyAdapter } from "./Services/PTY";
import { layer as NodePtyLive } from "./Layers/NodePTY";
import { TerminalManagerRuntime } from "./Layers/Manager";
import {
  prepareProviderAuthenticationSettings,
  resolveProviderAuthenticationLaunch,
} from "./providerAuthentication";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Lists OpenCode's standalone flag and Antigravity's login subcommand (1.5.17+).
const CURRENT_HELP =
  "FLAGS\n  --standalone  Run with a private server\n\nSUBCOMMANDS\n  login  Sign in\n";

function fixture(
  provider: ProviderKind,
  options?: { standalone?: boolean; helpExitCode?: number; help?: string },
) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "synara-login-")));
  roots.push(root);
  const homeDir = path.join(root, "home");
  const stateDir = path.join(root, "state");
  mkdirSync(homeDir);
  mkdirSync(stateDir);
  // Deliberately exercise an absolute executable containing spaces and shell metacharacters.
  const binaryPath = path.join(root, "provider ' fixture");
  writeFileSync(
    binaryPath,
    `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const env = process.env;
if (process.argv.includes('--help')) {
  console.log(${JSON.stringify(options?.help ?? (options?.standalone === false ? "USAGE\n  auth login" : CURRENT_HELP))});
  process.exit(${options?.helpExitCode ?? 0});
}
const home = env.CODEX_HOME || env.CLAUDE_CONFIG_DIR || env.CURSOR_CONFIG_DIR || env.GROK_HOME || env.PI_CODING_AGENT_DIR || env.HOME;
console.log(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), home, user: env.USER, logname: env.LOGNAME, ambient: env.OPENAI_API_KEY || env.FACTORY_API_KEY || env.WINDSURF_API_KEY || env.GEMINI_API_KEY || '', authority: env.SYNARA_AUTH_TOKEN || '', nativeFlag: env.ELECTRON_RUN_AS_NODE || '' }));
process.stdin.once('data', () => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, 'fixture-auth.json'), 'fixture-only'); process.exit(0); });
`,
    { mode: 0o755 },
  );
  const instanceId = `${provider}_work`;
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      [instanceId]: { driver: provider, config: { binaryPath } },
    },
  };
  const baseEnv = {
    PATH: path.dirname(process.execPath),
    HOME: homeDir,
    USER: "fixture-user",
    LOGNAME: "fixture-user",
    SYNARA_HOME: path.join(root, "synara"),
    OPENAI_API_KEY: "ambient-fixture",
    FACTORY_API_KEY: "ambient-fixture",
    WINDSURF_API_KEY: "ambient-fixture",
    windsurf_api_key: "ambient-lowercase-fixture",
    GEMINI_API_KEY: "ambient-fixture",
    SYNARA_AUTH_TOKEN: "authority-fixture",
    ELECTRON_RUN_AS_NODE: "1",
  };
  return { root, homeDir, stateDir, instanceId, settings, baseEnv };
}

it.skipIf(process.platform === "win32")(
  "opens an isolated account's sign-in page with the server's own home",
  async () => {
    const input = fixture("devin");
    const patch = prepareProviderAuthenticationSettings(input);
    const settings = patch ? applyServerSettingsPatch(input.settings, patch) : input.settings;
    // The platform opener the login reaches on PATH records what it was started with.
    const realOpeners = path.join(input.root, "real openers");
    const record = path.join(input.root, "opened.json");
    mkdirSync(realOpeners);
    writeFileSync(
      path.join(realOpeners, "open"),
      `#!${process.execPath}
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(`${record}.tmp`)}, JSON.stringify({
  argv: process.argv.slice(2),
  home: process.env.HOME,
  xdgConfig: process.env.XDG_CONFIG_HOME ?? null,
  path: process.env.PATH,
}));
fs.renameSync(${JSON.stringify(`${record}.tmp`)}, ${JSON.stringify(record)});
`,
      { mode: 0o755 },
    );
    const baseEnv = {
      ...input.baseEnv,
      PATH: `${realOpeners}${path.delimiter}${input.baseEnv.PATH}`,
    };
    const resolved = await resolveProviderAuthenticationLaunch({ ...input, settings, baseEnv });
    expect(resolved.env.HOME).not.toBe(input.homeDir);
    // The login opens its page the way agy does, from inside the terminal Synara gives it.
    const link = "https://accounts.google.com/o/oauth2/auth?state=a'b c&x=$HOME";
    const launch = { ...resolved, command: "/bin/sh", args: ["-c", 'open "$1"', "sh", link] };

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const manager = new TerminalManagerRuntime({
            logsDir: path.join(input.root, "logs"),
            ptyAdapter: yield* PtyAdapter,
            providerAuthResolver: async () => launch,
          });
          const open = {
            threadId: "auth-fixture",
            terminalId: "login",
            cwd: input.root,
            providerAuthInstanceId: input.instanceId,
          };
          try {
            yield* Effect.promise(() => manager.open(open));
            yield* Effect.promise(() => until(() => existsSync(record)));
            yield* Effect.promise(() => manager.close({ ...open, deleteHistory: true }));
          } finally {
            yield* Effect.sync(() => manager.dispose());
          }
        }),
      ).pipe(Effect.provide(Layer.provide(NodePtyLive, NodeServices.layer))),
    );

    expect(JSON.parse(readFileSync(record, "utf8"))).toEqual({
      argv: [link],
      home: input.homeDir,
      xdgConfig: null,
      path: baseEnv.PATH,
    });
  },
);

it.skipIf(process.platform === "win32")(
  "has an isolated Antigravity account print its sign-in link for Synara to open",
  async () => {
    const input = fixture("antigravity");
    const patch = prepareProviderAuthenticationSettings(input);
    const settings = patch ? applyServerSettingsPatch(input.settings, patch) : input.settings;
    // The platform opener on PATH records any attempt to open a browser.
    const realOpeners = path.join(input.root, "real openers");
    const record = path.join(input.root, "opened");
    mkdirSync(realOpeners);
    writeFileSync(
      path.join(realOpeners, "open"),
      `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(record)}, '');\n`,
      { mode: 0o755 },
    );
    const baseEnv = {
      ...input.baseEnv,
      PATH: `${realOpeners}${path.delimiter}${input.baseEnv.PATH}`,
    };
    const resolved = await resolveProviderAuthenticationLaunch({ ...input, settings, baseEnv });
    expect(resolved.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("true");
    expect(resolved.env.SSH_CONNECTION).toBeTruthy();
    expect(resolved.env.PATH).not.toContain("browser-openers");
    expect(resolved.clientOpensSignInLink).toBe(true);
    // Like agy 1.5: on a desktop it opens the page from PATH; over SSH it only prints the link.
    const agy = path.join(input.root, "agy");
    writeFileSync(
      agy,
      `#!${process.execPath}
const link = 'https://accounts.google.com/o/oauth2/auth?state=fixture';
if (!process.env.SSH_CONNECTION) require('node:child_process').spawnSync('open', [link]);
console.log('Open this link in a browser to log in with Google:\\n\\n  ' + link + '\\n');
console.log('Then paste the authorization code, or the full URL of the page you land on, and press Enter:');
setInterval(() => {}, 1000);
`,
      { mode: 0o755 },
    );
    const launch = { ...resolved, command: agy, args: ["acp", "--login"] };

    const snapshot = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const manager = new TerminalManagerRuntime({
            logsDir: path.join(input.root, "logs"),
            ptyAdapter: yield* PtyAdapter,
            providerAuthResolver: async () => launch,
          });
          const open = {
            threadId: "auth-fixture",
            terminalId: "login",
            cwd: input.root,
            providerAuthInstanceId: input.instanceId,
          };
          try {
            const output: string[] = [];
            manager.on("event", (event) => {
              if (event.type === "output") output.push(event.data);
            });
            const opened = yield* Effect.promise(() => manager.open(open));
            yield* Effect.promise(() =>
              until(() => output.join("").includes("paste the authorization code")),
            );
            yield* Effect.promise(() => manager.close({ ...open, deleteHistory: true }));
            return opened;
          } finally {
            yield* Effect.sync(() => manager.dispose());
          }
        }),
      ).pipe(Effect.provide(Layer.provide(NodePtyLive, NodeServices.layer))),
    );

    expect(snapshot.clientOpensSignInLink).toBe(true);
    expect(existsSync(record)).toBe(false);
  },
);

it("lets agy open the default Antigravity account's page in the server's own home", async () => {
  const input = fixture("antigravity");
  const config = input.settings.providerInstances[input.instanceId]!.config;
  const settings: ServerSettings = {
    ...input.settings,
    providerInstances: { antigravity: { driver: "antigravity", config } },
  };
  const launch = await resolveProviderAuthenticationLaunch({
    ...input,
    settings,
    instanceId: "antigravity",
    baseEnv: { ...input.baseEnv, DISPLAY: ":0" },
  });

  // This account keeps the OS keychain, which agy leaves for a file over SSH.
  expect(launch.env.HOME).toBe(input.homeDir);
  expect(launch.env.SSH_CONNECTION).toBeUndefined();
  expect(launch.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBeUndefined();
  expect(launch.env.DISPLAY).toBe(":0");
  expect(launch.clientOpensSignInLink).toBe(false);
});

it("has agy print the default account's link without a forwarded display when the server runs over SSH", async () => {
  const input = fixture("antigravity");
  const config = input.settings.providerInstances[input.instanceId]!.config;
  const settings: ServerSettings = {
    ...input.settings,
    providerInstances: { antigravity: { driver: "antigravity", config } },
  };
  const launch = await resolveProviderAuthenticationLaunch({
    ...input,
    settings,
    instanceId: "antigravity",
    baseEnv: {
      ...input.baseEnv,
      SSH_CONNECTION: "10.0.0.2 51000 10.0.0.1 22",
      DISPLAY: "localhost:10.0",
      WAYLAND_DISPLAY: "wayland-0",
    },
  });

  // A browser on the forwarded display would open next to the one Synara opens.
  expect(launch.env.SSH_CONNECTION).toBe("10.0.0.2 51000 10.0.0.1 22");
  expect(launch.env.DISPLAY).toBeUndefined();
  expect(launch.env.WAYLAND_DISPLAY).toBeUndefined();
  expect(launch.clientOpensSignInLink).toBe(true);
});

it("leaves the openers alone for a login that runs in the server's own home", async () => {
  const input = fixture("codex");
  const launch = await resolveProviderAuthenticationLaunch(input);

  expect(launch.env.HOME).toBe(input.homeDir);
  expect(launch.env.PATH).not.toContain("browser-openers");
});

async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline)
      throw new Error("Fixture terminal did not reach the expected state.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

it.skipIf(process.platform === "win32").each([
  ["codex", ["login"]],
  ["claudeAgent", ["auth", "login"]],
  ["cursor", ["login"]],
  ["devin", ["auth", "login"]],
  ["antigravity", ["login"]],
  ["grok", ["login"]],
  ["droid", []],
  ["opencode", ["auth", "login", "--standalone"]],
  ["pi", []],
  ["omp", []],
] as const)(
  "runs %s authentication through a real isolated PTY and preserves a completed login on reattach",
  async (provider, argv) => {
    const input = fixture(provider);
    const patch = prepareProviderAuthenticationSettings(input);
    const settings = patch ? applyServerSettingsPatch(input.settings, patch) : input.settings;
    const launch = await resolveProviderAuthenticationLaunch({ ...input, settings });
    // Native providers must persist exactly the roots later managed sessions receive.
    if (["devin", "antigravity", "droid"].includes(provider)) {
      const instance = deriveProviderInstances(settings).find(
        (entry) => entry.instanceId === input.instanceId,
      )!;
      const options = providerStartOptionsFromInstance(instance) as Record<
        string,
        { environment: Record<string, string> }
      >;
      expect(options[provider]?.environment.HOME).toBe(launch.env.HOME);
      expect(options[provider]?.environment.XDG_DATA_HOME).toBe(launch.env.XDG_DATA_HOME);
      if (provider === "antigravity") {
        expect(launch.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("true");
        expect(launch.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
        expect(options[provider]?.environment.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("true");
      }
      if (provider === "droid") expect(options[provider]?.environment.FACTORY_API_KEY).toBe("");
      if (provider === "devin")
        expect(
          getDevinApiKeyEnv({ ...input.baseEnv, ...options[provider]?.environment }),
        ).toBeUndefined();
    }
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const ptyAdapter = yield* PtyAdapter;
          const manager = new TerminalManagerRuntime({
            logsDir: path.join(input.root, "logs"),
            ptyAdapter,
            providerAuthResolver: async () => launch,
          });
          try {
            const events: string[] = [];
            manager.on("event", (event) => {
              if (event.type === "output") events.push(event.data);
            });
            const open = {
              threadId: "auth-fixture",
              terminalId: "login",
              cwd: input.root,
              providerAuthInstanceId: input.instanceId,
            };
            const snapshot = yield* Effect.promise(() => manager.open(open));
            expect(snapshot.status).toBe("running");
            yield* Effect.promise(() => until(() => events.join("").includes('"argv"')));
            const line = events
              .join("")
              .split(/\r?\n/)
              .find((value) => value.startsWith('{"argv"'))!;
            const output = JSON.parse(line);
            expect(output.argv).toEqual(argv);
            expect(output.cwd).toBe(launch.cwd);
            expect(output.home.startsWith(input.root)).toBe(true);
            expect(output.home).not.toBe(input.homeDir);
            expect(output.ambient).toBe("");
            expect(output.authority).toBe("");
            expect(output.nativeFlag).toBe("");
            expect(output.user).toBe("fixture-user");
            expect(output.logname).toBe("fixture-user");
            const exited = new Promise<void>((resolve) =>
              manager.on("event", (event) => {
                if (event.type === "exited") resolve();
              }),
            );
            yield* Effect.promise(() => manager.write({ ...open, data: "complete\r" }));
            yield* Effect.promise(() => exited);
            expect(readFileSync(path.join(output.home, "fixture-auth.json"), "utf8")).toBe(
              "fixture-only",
            );
            const reattached = yield* Effect.promise(() => manager.open(open));
            expect(reattached.status).toBe("exited");
            expect(reattached.exitCode).toBe(0);
            expect(
              readdirSync(path.join(input.root, "logs")).filter((name) => name.endsWith(".log")),
            ).toEqual([]);
            yield* Effect.promise(() => manager.close({ ...open, deleteHistory: true }));
          } finally {
            yield* Effect.sync(() => manager.dispose());
          }
        }),
      ).pipe(Effect.provide(Layer.provide(NodePtyLive, NodeServices.layer))),
    );
  },
);

it.skipIf(process.platform === "win32").each([0, 1])(
  "detects OpenCode standalone login even when help exits with %s",
  async (helpExitCode) => {
    const input = fixture("opencode", { helpExitCode });
    const launch = await resolveProviderAuthenticationLaunch(input);
    expect(launch.args).toEqual(["auth", "login", "--standalone"]);
    expect(launch.env.HOME).not.toBe(input.homeDir);
    expect(launch.env.XDG_DATA_HOME).toBe(path.join(launch.env.HOME!, ".local", "share"));
  },
);

it.skipIf(process.platform === "win32")(
  "keeps legacy OpenCode login arguments when standalone is unavailable",
  async () => {
    const launch = await resolveProviderAuthenticationLaunch(
      fixture("opencode", { standalone: false }),
    );
    expect(launch.args).toEqual(["auth", "login"]);
  },
);

it.skipIf(process.platform === "win32")(
  "keeps the interactive Antigravity sign-in when the CLI has no login subcommand",
  async () => {
    const launch = await resolveProviderAuthenticationLaunch(
      fixture("antigravity", {
        help: "Usage of agy:\n  --model  Model\n\nAvailable subcommands:\n  acp  Start the ACP server\n",
      }),
    );
    expect(launch.args).toEqual([]);
    expect(launch.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
  },
);

it.skipIf(process.platform === "win32")(
  "disables the Antigravity updater even when the account configures it",
  async () => {
    const input = fixture("antigravity");
    const instance = input.settings.providerInstances[input.instanceId]!;
    input.settings = {
      ...input.settings,
      providerInstances: {
        [input.instanceId]: {
          ...instance,
          environment: [{ name: "AGY_CLI_DISABLE_AUTO_UPDATE", value: "false" }],
        },
      },
    };
    const launch = await resolveProviderAuthenticationLaunch(input);
    expect(launch.args).toEqual(["login"]);
    expect(launch.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
  },
);

it("preserves selected native credentials and imported directories while preparing account isolation", async () => {
  const input = fixture("devin");
  const imported = path.join(input.root, "imported");
  input.settings = {
    ...input.settings,
    providerInstances: {
      [input.instanceId]: {
        driver: "devin",
        config: { profileDir: imported, binaryPath: path.join(input.root, "provider ' fixture") },
        environment: [{ name: "WINDSURF_API_KEY", value: "selected-fixture", sensitive: true }],
      },
    },
  };
  const patch = prepareProviderAuthenticationSettings(input)!;
  const settings = applyServerSettingsPatch(input.settings, patch);
  const instance = deriveProviderInstances(settings).find(
    (entry) => entry.instanceId === input.instanceId,
  )!;
  expect(instance.environment.HOME).toBe(imported);
  expect(instance.environment.WINDSURF_API_KEY).toBe("selected-fixture");
  const launch = await resolveProviderAuthenticationLaunch({ ...input, settings });
  expect(launch.env.WINDSURF_API_KEY).toBe("selected-fixture");
  expect(prepareProviderAuthenticationSettings({ ...input, settings })).toBeNull();
});

it("refuses disabled accounts and external OpenCode servers before preparing a login", () => {
  const input = fixture("opencode");
  input.settings = {
    ...input.settings,
    providerInstances: { [input.instanceId]: { driver: "opencode", enabled: false } },
  };
  expect(() => prepareProviderAuthenticationSettings(input)).toThrow(/missing or disabled/);
  input.settings = {
    ...input.settings,
    providerInstances: {
      [input.instanceId]: {
        driver: "opencode",
        config: { serverUrl: "https://example.invalid" },
      },
    },
  };
  expect(() => prepareProviderAuthenticationSettings(input)).toThrow(/Authenticate on that server/);
});

it("prepares account roots against current settings without dropping an account added by another client", async () => {
  const input = fixture("devin");
  const stalePatch = prepareProviderAuthenticationSettings(input)!;
  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      yield* service.updateSettings({
        providerInstances: {
          ...input.settings.providerInstances,
          devin_other: { driver: "devin", displayName: "Other" },
        },
      });
      const updated = yield* service.updateSettings(
        stalePatch,
        (current) => prepareProviderAuthenticationSettings({ ...input, settings: current }) ?? {},
      );
      expect(updated.providerInstances.devin_other?.displayName).toBe("Other");
      expect(
        deriveProviderInstances(updated).find((entry) => entry.instanceId === input.instanceId)
          ?.environment.HOME,
      ).toContain(input.stateDir);
    }).pipe(Effect.provide(ServerSettingsService.layerTest(input.settings))),
  );
});
