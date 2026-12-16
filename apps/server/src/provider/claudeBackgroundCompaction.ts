import type { Settings } from "@anthropic-ai/claude-agent-sdk";
import {
  allowsClaudeCompactionCopy,
  hasClaudeRoutingOverrides,
} from "./claudeCompactionSettings.ts";
import type { makeClaudeCompactionCopyStore } from "./claudeCompactionCopyStore.ts";

// A new message invalidates the copy, so only start early if another similar turn would fill the window.
export function claudeCompactionDue(
  used: number,
  threshold: number,
  previous: number | undefined,
  retained: number,
): boolean {
  if (!Number.isFinite(used) || !Number.isFinite(threshold) || threshold <= retained) return false;
  const filled = (used - retained) / (threshold - retained);
  const growth = previous === undefined ? 0 : Math.max(0, used - previous);
  return filled >= 0.65 && (used + growth >= threshold || filled >= 0.95);
}

interface BackgroundOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly store: ReturnType<typeof makeClaudeCompactionCopyStore>;
  readonly query: {
    // Present on supported CLI/SDK pairs, absent from the public Query declaration.
    getSettings?: () => Promise<{ effective: Settings }>;
    applyFlagSettings: (settings: { precomputeCompactionEnabled: false }) => Promise<void>;
  };
  readonly compact: (
    id: string,
    controller: AbortController,
  ) => Promise<{ before: number; after: number }>;
  readonly canDiscard?: () => boolean;
  readonly reportFailure: (stage: "prepare" | "discard") => void;
}

interface ClaudeCompactionCut {
  readonly sourceId: string;
  readonly assistantUuid: string;
  readonly used: number;
  readonly threshold: number;
}

export function makeClaudeBackgroundCompaction(options: BackgroundOptions) {
  const { cwd, env, store, query } = options;
  let previousUsage: number | undefined;
  let lastAttemptUsage: number | undefined;
  let retained = 0;
  let disabledNativePrecompute = false;
  let active: AbortController | undefined;
  let settled = Promise.resolve();
  let ready: (ClaudeCompactionCut & { copyId: string; after: number }) | undefined;

  async function eligible(signal: AbortSignal) {
    if (!query.getSettings || !(await allowsClaudeCompactionCopy(cwd, env))) return false;
    const { effective } = await query.getSettings();
    if (
      signal.aborted ||
      hasClaudeRoutingOverrides(effective) ||
      effective.autoCompactEnabled === false
    )
      return false;
    if (disabledNativePrecompute) return effective.precomputeCompactionEnabled === false;
    if (effective.precomputeCompactionEnabled === false) return false;

    // Only one compactor should spend tokens on this turn.
    await query.applyFlagSettings({ precomputeCompactionEnabled: false });
    disabledNativePrecompute =
      (await query.getSettings()).effective.precomputeCompactionEnabled === false;
    return disabledNativePrecompute;
  }

  async function discard(id: string) {
    if (options.canDiscard?.() === false) return;
    await store.discard(id).catch(() => options.reportFailure("discard"));
  }

  async function prepare(cut: ClaudeCompactionCut, controller: AbortController) {
    let copyId: string | undefined;
    const { signal } = controller;
    try {
      // getSettings can hang after the CLI disconnects.
      const settingsSignal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      const cancelled = Promise.withResolvers<boolean>();
      settingsSignal.addEventListener("abort", () => cancelled.resolve(false), { once: true });
      if (!(await Promise.race([eligible(settingsSignal), cancelled.promise])) || signal.aborted)
        return;
      copyId = await store.fork(cut.sourceId, cut.assistantUuid);
      if (signal.aborted) return;
      const { before, after } = await options.compact(copyId, controller);
      if (signal.aborted || after >= before || after >= cut.threshold) return;
      if (!(await store.verify(cut.sourceId, cut.assistantUuid, copyId)) || signal.aborted) return;
      ready = { ...cut, copyId, after };
      copyId = undefined;
    } catch {
      if (!signal.aborted) options.reportFailure("prepare");
    } finally {
      if (copyId) await discard(copyId);
    }
  }

  function cancel() {
    active?.abort();
    if (ready) {
      const { copyId } = ready;
      ready = undefined;
      settled = Promise.all([settled, discard(copyId)]).then(() => undefined);
    }
  }

  return {
    cancel,
    async stop() {
      cancel();
      await settled;
    },
    reset(tokens = 0) {
      cancel();
      retained = tokens;
      previousUsage = undefined;
      lastAttemptUsage = undefined;
    },
    observe(cut: ClaudeCompactionCut) {
      const due = claudeCompactionDue(cut.used, cut.threshold, previousUsage, retained);
      previousUsage = cut.used;
      // After a cancelled or failed attempt, wait for another 5% of context.
      if (
        !due ||
        active ||
        ready ||
        (lastAttemptUsage !== undefined && cut.used < lastAttemptUsage + 0.05 * cut.threshold)
      ) {
        return;
      }
      lastAttemptUsage = cut.used;
      const controller = new AbortController();
      active = controller;
      const timer = setTimeout(() => controller.abort(), 120_000);
      const job = prepare(cut, controller).finally(() => {
        clearTimeout(timer);
        active = undefined;
      });
      settled = Promise.all([settled, job]).then(() => undefined);
    },
    async claim(sourceId: string, assistantUuid: string, stillIdle: () => boolean) {
      const candidate = ready;
      if (
        !candidate ||
        candidate.sourceId !== sourceId ||
        candidate.assistantUuid !== assistantUuid
      ) {
        return;
      }
      if (
        !(await store.verify(sourceId, assistantUuid, candidate.copyId)) ||
        !(await allowsClaudeCompactionCopy(cwd, env)) ||
        ready !== candidate ||
        !stillIdle()
      ) {
        return;
      }
      ready = undefined;
      return { ...candidate, discard: () => discard(candidate.copyId) };
    },
  };
}
