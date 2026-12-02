import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

import { ServerConfig } from "../config";
import { ServerSettingsService } from "../serverSettings";
import { resolveProviderAuthenticationLaunch } from "../terminal/providerAuthentication";
import { __resetProviderUsageCacheForTests, listProviderUsage } from "./index";

// A local CLI fixture models sign-in, refresh and quota. No Google account or system keyring is used.
it.skipIf(process.platform === "win32")(
  "refreshes two AGY accounts in their respective login directories during concurrent usage polls",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "synara-agy-account-test-"));
    const binaryPath = path.join(root, "agy");
    const config = ServerConfig.layerTest(
      root,
      { prefix: "agy-isolation-" },
      { homeDir: root },
    ).pipe(Layer.provide(NodeServices.layer));
    const accounts = ["antigravity_one", "antigravity_two"] as const;
    try {
      await writeFile(
        binaryPath,
        `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
if (process.argv.includes('--version')) { console.log('1.5.20'); process.exit(0); }
if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== 'true') process.exit(2);
const store = path.join(process.env.HOME, 'fixture-account.json');
if (process.argv[2] === 'fixture-login') {
  fs.writeFileSync(store, JSON.stringify({ account: process.argv[3], generation: 0 }), {mode: 0o600});
} else if (process.argv.includes('/usage')) {
  const session = JSON.parse(fs.readFileSync(store));
  session.generation++;
  fs.writeFileSync(store, JSON.stringify(session));
  const remaining_fraction = session.account === 'antigravity_one' ? 0.25 : 0.75;
  console.log(JSON.stringify({ status:'SUCCESS', num_turns:0, command:{ name:'usage', data:{groups:[
    {name:'Gemini Models',buckets:[{id:'gemini-weekly',window:'weekly',remaining_fraction}]}
  ]}}}));
} else process.exit(3);
`,
        { mode: 0o700 },
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const service = yield* ServerSettingsService;
          const cfg = yield* ServerConfig;
          const accountConfig = {
            driver: "antigravity" as const,
            config: { binaryPath },
            environment: [{ name: "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", value: "false" }],
          };
          const settings = yield* service.updateSettings({
            providerInstances: {
              antigravity: { driver: "antigravity", enabled: false },
              antigravity_one: accountConfig,
              antigravity_two: accountConfig,
            },
          });
          const homes: string[] = [];
          for (const instanceId of accounts) {
            const launch = yield* Effect.promise(() =>
              resolveProviderAuthenticationLaunch({
                settings,
                instanceId,
                stateDir: cfg.stateDir,
                homeDir: root,
                baseEnv: { HOME: root, PATH: process.env.PATH },
              }),
            );
            homes.push(launch.env.HOME!);
            yield* Effect.promise(() =>
              promisify(execFile)(launch.command, ["fixture-login", instanceId], {
                env: launch.env,
                cwd: launch.cwd,
              }),
            );
          }
          expect(new Set(homes).size).toBe(2);
          expect(homes).not.toContain(root);
          for (const generation of [1, 2]) {
            const snapshots = yield* listProviderUsage({
              provider: "antigravity",
              forceRefresh: true,
            });
            expect(
              snapshots.map((s) => [s.instanceId, s.status, s.limits[0]?.usedPercent]).sort(),
            ).toEqual([
              [accounts[0], "ok", 75],
              [accounts[1], "ok", 25],
            ]);
            for (const [index, home] of homes.entries()) {
              const state = yield* Effect.promise(() =>
                readFile(path.join(home, "fixture-account.json"), "utf8"),
              );
              expect(JSON.parse(state)).toEqual({ account: accounts[index], generation });
            }
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(NodeServices.layer, config, ServerSettingsService.layerTest()),
          ),
          Effect.scoped,
        ),
      );
    } finally {
      __resetProviderUsageCacheForTests();
      await rm(root, { recursive: true, force: true });
    }
  },
);
