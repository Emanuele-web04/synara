// FILE: ProofCard.tsx
// Purpose: The merge proof, HoloBot's signature card (thread/ProofCard.tsx + ProofBadge.tsx):
//          "Merge PR #12 into main?" with the pull request and what changed (PR #12 · +12 −3 · 4 files), the
//          proof as a checklist (checks green on the current head, the branch up to date with
//          its base, no conflicts, the diff's red flags, never trusted away), then its answers:
//          Merge (primary, only when the server says the proof is ready; the merge is the
//          user's, asked once more in a dialog), Update branch when behind, Refresh. Shown in a
//          task's pane when Settings → Mates → Merge proof is on and the task has a pull
//          request (mates.mergeProof / merge / updateBranch). A card of the same height holds
//          its place while it loads; it reads the proof again when the task moves on or its pull
//          request changes, and every 20 s while checks run (for five minutes at most).
// Layer: SynMate thread UI
// Exports: ProofCard

import type { MateMergeProof, HubWorkState, ThreadId } from "@synara/contracts";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "~/i18n";
import { CircleAlertIcon } from "~/lib/icons";
import { readNativeApi } from "~/nativeApi";
import { errorCodeOf } from "~/mates/matesStore";

import { describeMatesError, toastMatesError } from "../matesErrors";
import { Alert, AlertDescription } from "../../ui/alert";
import { Skeleton } from "../../ui/skeleton";
import { toastManager } from "../../ui/toast";
import { AlertDialog } from "../kit/Dialog";
import { DiffStat } from "../../ui/diff-stat";
import { CapsuleButton, StatusChip } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { StatusMark, type MarkShape, type MarkTone } from "./CardParts";
import { ChoiceHead } from "./ChoiceParts";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly proof: MateMergeProof }
  /** The server has no pull request for the task (yet): no card. */
  | { readonly kind: "none" }
  | { readonly kind: "error"; readonly message: string };

type Check = { readonly tone: "good" | "bad" | "attention" | "muted"; readonly text: string };

/** While checks run, the proof is read again this often, this many times at most. */
const PENDING_POLL_MS = 20_000;
const PENDING_POLLS = 15;

/** The server's "no pull request yet" (mates.mergeProof fails with code `invalid`). */
function isNoPullRequest(error: unknown): boolean {
  return errorCodeOf(error) === "invalid" || /no pull request/i.test(describeMatesError(error));
}

const MARK: Record<Check["tone"], { readonly shape: MarkShape; readonly tone: MarkTone }> = {
  good: { shape: "check", tone: "good" },
  bad: { shape: "cross", tone: "bad" },
  attention: { shape: "dot", tone: "attention" },
  muted: { shape: "ring", tone: "muted" },
};

function useChecklist(proof: MateMergeProof): readonly Check[] {
  const { t } = useTranslation();
  const checks: Check[] = [
    {
      tone:
        proof.checks === "passing"
          ? "good"
          : proof.checks === "pending"
            ? "attention"
            : proof.checks === "failing"
              ? "bad"
              : "muted",
      text: `${t(`mates:proof_checks_${proof.checks}`)}${
        proof.failingChecks.length > 0 ? ` · ${proof.failingChecks.join(", ")}` : ""
      }`,
    },
    {
      tone: proof.behind ? "attention" : "good",
      text: proof.behind
        ? t("mates:proof_behind", { base: proof.baseBranch })
        : t("mates:proof_current", { base: proof.baseBranch }),
    },
  ];
  if (proof.conflicts) checks.push({ tone: "bad", text: t("mates:proof_conflicts") });
  for (const flag of proof.redFlags) {
    checks.push({
      tone: flag.kind === "outside-scope" ? "attention" : "bad",
      text: `${t(`mates:proof_flag_${flag.kind}`)} · ${flag.file}${flag.detail ? ` · ${flag.detail}` : ""}`,
    });
  }
  return checks;
}

function Checklist({ proof }: { readonly proof: MateMergeProof }) {
  const { t } = useTranslation();
  const checks = useChecklist(proof);
  return (
    <ul className="checklist" aria-label={t("mates:proofChecks")}>
      {checks.map((check) => (
        <li key={check.text} className={`checklist__item checklist__item--${check.tone}`}>
          <StatusMark shape={MARK[check.tone].shape} tone={MARK[check.tone].tone} />
          <span className="checklist__text">{check.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** The card's place while the proof loads: its frame, a title and three lines, no jump. */
function ProofSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="squircle choice proof-card proof-card--loading" aria-busy role="status">
      <span className="sr-only">{t("mates:proofLoading")}</span>
      <Skeleton className="h-3.5 w-2/5 rounded-full" aria-hidden />
      <Skeleton className="h-2.5 w-[72%] rounded-full" aria-hidden />
      <Skeleton className="h-2.5 w-[72%] rounded-full" aria-hidden />
      <Skeleton className="h-2.5 w-[48%] rounded-full" aria-hidden />
    </div>
  );
}

export function ProofCard({
  threadId,
  prUrl,
  taskState,
}: {
  readonly threadId: ThreadId;
  /** The task's known pull request: a new one reads the proof again. */
  readonly prUrl: string;
  /** Where the task stands: a change (a push, a finished run) reads the proof again. */
  readonly taskState: HubWorkState | null;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [busy, setBusy] = useState<"merge" | "update" | "refresh" | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Only the newest read lands (a slow one never overwrites a later one).
  const latestRead = useRef(0);

  const load = (quiet: boolean) => {
    const api = readNativeApi();
    if (!api) return;
    const read = latestRead.current + 1;
    latestRead.current = read;
    if (!quiet) setBusy((current) => current ?? "refresh");
    void api.mates
      .mergeProof({ threadId })
      .then((proof) => {
        if (latestRead.current === read) setState({ kind: "ready", proof });
      })
      .catch((error: unknown) => {
        if (latestRead.current !== read) return;
        setState(
          isNoPullRequest(error)
            ? { kind: "none" }
            : { kind: "error", message: describeMatesError(error) },
        );
      })
      .finally(() => {
        if (!quiet) setBusy((current) => (current === "refresh" ? null : current));
      });
  };
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  // A new task, pull request or task state: read the proof again (the card keeps its place).
  useEffect(() => {
    loadRef.current(true);
  }, [threadId, prUrl, taskState]);

  // Checks still running: look again every 20 s, for five minutes at most.
  const pendingHead =
    state.kind === "ready" && state.proof.state === "open" && state.proof.checks === "pending"
      ? state.proof.headSha
      : null;
  useEffect(() => {
    if (!pendingHead) return;
    let polls = 0;
    const timer = window.setInterval(() => {
      polls += 1;
      loadRef.current(true);
      if (polls >= PENDING_POLLS) window.clearInterval(timer);
    }, PENDING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [pendingHead]);

  if (state.kind === "loading") return <ProofSkeleton />;
  if (state.kind === "none") return null;
  if (state.kind === "error") {
    return (
      <div className="squircle choice proof-card proof-card--error">
        <Alert variant="error" size="sm">
          <CircleAlertIcon />
          <AlertDescription>{t("mates:proofUnavailable")}</AlertDescription>
        </Alert>
        <div className="choice__pair">
          <CapsuleButton
            kind="ghost"
            loading={busy === "refresh"}
            disabled={busy !== null}
            onClick={() => load(false)}
          >
            {t("mates:proof_refresh")}
          </CapsuleButton>
        </div>
      </div>
    );
  }
  const { proof } = state;
  const open = proof.state === "open";

  const merge = () => {
    const api = readNativeApi();
    if (!api) return;
    setBusy("merge");
    void api.mates
      .merge({ threadId, headSha: proof.headSha })
      .then((result) => {
        setState({ kind: "ready", proof: result.proof });
        toastManager.add({
          type: result.outcome === "refused" ? "warning" : "success",
          title:
            result.outcome === "merged"
              ? t("mates:proof_merged")
              : result.outcome === "enqueued"
                ? t("mates:proof_enqueued")
                : (result.message ?? t("mates:proof_refused")),
        });
      })
      .catch((error: unknown) => toastMatesError(t("mates:proof_mergeFailed"), error))
      .finally(() => {
        setBusy(null);
        setConfirming(false);
      });
  };

  const updateBranch = () => {
    const api = readNativeApi();
    if (!api) return;
    setBusy("update");
    void api.mates
      .updateBranch({ threadId })
      .then((next) => setState({ kind: "ready", proof: next }))
      .catch((error: unknown) => toastMatesError(t("mates:proof_updateFailed"), error))
      .finally(() => setBusy(null));
  };

  return (
    <div
      className={open ? "squircle choice proof-card" : "squircle choice proof-card choice--done"}
    >
      <ChoiceHead
        title={
          proof.state === "merged"
            ? t("mates:proof_merged")
            : proof.state === "closed"
              ? t("mates:proof_closed")
              : t("mates:proof_title", { number: proof.prNumber, base: proof.baseBranch })
        }
      >
        <StatusChip
          tone={
            proof.ready
              ? "good"
              : proof.state === "merged" || proof.state === "closed"
                ? "muted"
                : "attention"
          }
          label={
            proof.ready
              ? t("mates:proof_ready")
              : proof.state === "merged"
                ? t("mates:proof_merged")
                : proof.state === "closed"
                  ? t("mates:proof_closed")
                  : t("mates:proof_notReady")
          }
        />
      </ChoiceHead>
      <p className="proof-card__meta">
        <a href={proof.prUrl} target="_blank" rel="noreferrer">
          {t("mates:pullNumber", { number: proof.prNumber })}
        </a>
        {" · "}
        <span className="diffstat">
          <DiffStat insertions={proof.additions} deletions={proof.deletions} />
          {" · "}
          {t("mates:files", { count: proof.changedFiles })}
        </span>
      </p>
      <Checklist proof={proof} />
      {open ? (
        <div className="choice__pair" role="group" aria-label={t("mates:answers")}>
          <CapsuleButton
            kind="primary"
            loading={busy === "merge"}
            disabled={!proof.ready || busy !== null}
            onClick={() => setConfirming(true)}
          >
            {t("mates:proof_merge")}
          </CapsuleButton>
          {proof.behind ? (
            <CapsuleButton
              kind="normal"
              loading={busy === "update"}
              disabled={busy !== null}
              onClick={updateBranch}
            >
              {t("mates:proof_updateBranch")}
            </CapsuleButton>
          ) : null}
          <CapsuleButton
            kind="ghost"
            loading={busy === "refresh"}
            disabled={busy !== null}
            onClick={() => load(false)}
          >
            {t("mates:proof_refresh")}
          </CapsuleButton>
        </div>
      ) : proof.state === "merged" ? (
        <p className="choice__chosen">
          <Icon name="check" size="sm" />
          {t("mates:proof_merged")}
        </p>
      ) : (
        <p className="choice__chosen">{t("mates:proof_closed")}</p>
      )}
      <AlertDialog
        open={confirming}
        title={t("mates:proofMergeConfirmTitle", { number: proof.prNumber })}
        message={t("mates:proofMergeConfirmBody", { base: proof.baseBranch })}
        confirmLabel={t("mates:proof_merge")}
        busy={busy === "merge"}
        onConfirm={merge}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
