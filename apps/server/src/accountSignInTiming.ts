import { logAccountSession } from "./accountAuth";

export type SignInStep =
  | "instance"
  | "browser"
  | "code_exchange"
  | "workspace_probe"
  | "workspace_refresh"
  | "credentials"
  | "device_registration"
  | "host_link"
  | "final_me";

export type SignInOutcome = "signed_in" | "signed_out" | "failed";

export interface SignInTiming {
  measure<A>(step: SignInStep, run: () => Promise<A>): Promise<A>;
  waitFor(work: Promise<unknown>): void;
  settle<A extends { readonly state: string }>(result: Promise<A>): Promise<A>;
}

/** Durations and step names only: never the code, tokens, email, ids or URLs. */
export function createSignInTiming(
  baseDir: string,
  path: "otp" | "sso",
  now: () => number = () => performance.now(),
): SignInTiming {
  const startedAt = now();
  const durations: Partial<Record<SignInStep, number>> = {};
  let running = 0;
  let settled: { outcome: SignInOutcome; returnedMs: number } | undefined;
  let logged = false;

  function logWhenDone(): void {
    if (logged || !settled || running > 0) return;
    logged = true;
    const detail: Record<string, string | number> = {
      path,
      outcome: settled.outcome,
    };
    for (const [step, ms] of Object.entries(durations)) detail[`${step}_ms`] = ms;
    detail.returned_ms = settled.returnedMs;
    logAccountSession(baseDir, "sign_in_timing", detail);
  }

  return {
    async measure(step, run) {
      const stepStartedAt = now();
      running += 1;
      try {
        return await run();
      } finally {
        durations[step] = Math.round(now() - stepStartedAt);
        running -= 1;
        logWhenDone();
      }
    },
    waitFor(work) {
      running += 1;
      const done = () => {
        running -= 1;
        logWhenDone();
      };
      work.then(done, done);
    },
    settle(result) {
      const finish = (outcome: SignInOutcome) => {
        settled = { outcome, returnedMs: Math.round(now() - startedAt) };
        logWhenDone();
      };
      return result.then(
        (value) => {
          finish(value.state === "signed-in" ? "signed_in" : "signed_out");
          return value;
        },
        (error: unknown) => {
          finish("failed");
          throw error;
        },
      );
    },
  };
}
