// What every SynMate scenario config shares: one isolated Synara started by start-app.ts, one
// browser target, one worker. The configs differ only in the flavor they start and the scenarios
// they run.
import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

const LOOPBACK = "127.0.0.1";

/**
 * The config of the run named `name`: it starts `start-app.ts` with `flags` and runs the scenarios
 * under `tests`. The app's log goes to `.e2e/<log>.log`.
 */
export const scenarioConfig = (run: {
  readonly name: string;
  readonly tests: string;
  readonly flags?: readonly string[];
  readonly log: string;
}) =>
  ({
    tests: run.tests,
    targets: [
      {
        name: run.name,
        engine: web({ viewport: { width: 1440, height: 900 } }),
        app: {
          url: `http://${LOOPBACK}:0`,
          command: {
            executable: process.execPath,
            args: ["start-app.ts", "{port}", ...(run.flags ?? [])],
            // The runner passes only PATH, HOME and the temp variables; the app and the tests must
            // agree on the scenario folder.
            inheritEnv: ["MATES_SCENARIO_DIR"],
            startupTimeout: 300_000,
            log: `.e2e/${run.log}.log`,
          },
        },
      },
    ],
    // One server holds every test's state.
    workers: 1,
    timeout: 300_000,
    assertionTimeout: 20_000,
    video: "retain-on-failure",
    trace: "on",
    reporters: ["list", "markdown"],
  }) satisfies E2EConfig;
