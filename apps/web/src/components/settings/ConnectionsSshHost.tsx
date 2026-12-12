// FILE: ConnectionsSshHost.tsx
// Purpose: Settings → Connections → SSH: the SSH hosts card and the dialog that
//          checks a host, sets up the Synara runtime over SSH, and connects to it.
// Layer: Settings UI components
// Exports: ConnectionsSshHosts

import {
  type AccountHost,
  type RemoteAccessResult,
  type SshHostEntry,
  SshHostTarget,
} from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { useHostConnections, useHosts } from "~/hooks/useHosts";
import { useTranslation } from "~/i18n";
import { activateHost } from "~/lib/hosts/activeHost";
import { readHostsApi } from "~/lib/hosts/api";
import { invalidateHostConnections, invalidateRemoteHosts } from "~/lib/hosts/queries";
import { pollWhile } from "~/lib/hosts/pollWhile";
import { callRemoteAccess, remoteAccessErrorMessage } from "~/lib/hosts/remoteAccess";
import { CheckIcon, XIcon } from "~/lib/icons";
import { cn, isMacNavigatorPlatform } from "~/lib/utils";
import { ensureNativeApi, readNativeApi } from "~/nativeApi";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CopyTextButton } from "../ui/copyTextButton";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { StatusDot } from "../ui/status-chip";
import { toastManager } from "../ui/toast";
import { UsageProgressTrack } from "../UsageProgressTrack";
import { SettingsListRow } from "./SettingsPanelPrimitives";

type SshProbe = Extract<RemoteAccessResult, { kind: "ssh-probe" }>;
type CopyProgress = Extract<RemoteAccessResult, { kind: "ssh-runtime-progress" }>;
type SshHostVersion = Extract<RemoteAccessResult, { kind: "ssh-host-versions" }>["hosts"][number];
type StepId = "connect" | "check" | "install" | "open";
type StepState = "pending" | "active" | "done" | "failed";

interface Failure {
  readonly step: StepId;
  readonly title: string;
  readonly detail?: string;
  readonly command?: string;
  /** Failures before installation leave the host untouched. */
  readonly untouched: boolean;
}

type Phase =
  | { readonly kind: "choose" }
  | {
      readonly kind: "running";
      readonly step: StepId;
      readonly probe?: SshProbe;
      readonly progress?: CopyProgress;
    }
  | {
      readonly kind: "failed";
      readonly failure: Failure;
      readonly probe?: SshProbe;
      /** Set once the host is paired: retrying only reconnects. */
      readonly hostId?: string;
    };

const STEPS: readonly StepId[] = ["connect", "check", "install", "open"];
const SSH_HOSTS_QUERY_KEY = ["local-ssh-hosts"] as const;
const SSH_HOST_VERSIONS_QUERY_KEY = ["ssh-host-versions"] as const;
const isSshHostTarget = Schema.is(SshHostTarget);

/** `only` limits `ssh -G` (which runs `Match exec` blocks) to the aliases a view shows. */
function useLocalSshHosts(enabled: boolean, only?: readonly string[]) {
  return useQuery({
    queryKey: [...SSH_HOSTS_QUERY_KEY, only ?? "all"],
    queryFn: async ({ signal }) => {
      const result = await callRemoteAccess(
        { operation: "list-ssh-aliases", ...(only ? { only } : {}) },
        { signal },
      );
      return result.kind === "ssh-aliases" ? result.hosts : [];
    },
    enabled,
    retry: false,
    staleTime: 30_000,
  });
}

function destinationLabel(entry: SshHostEntry | undefined): string | undefined {
  if (!entry?.hostname) return undefined;
  const target = entry.user ? `${entry.user}@${entry.hostname}` : entry.hostname;
  return entry.proxyJump ? `${target} · via ${entry.proxyJump}` : target;
}

/** The SSH hosts card: an Add host row followed by the SSH hosts this controller has paired. */
export function ConnectionsSshHosts() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const remote = useHosts({ enabled: true });
  const connections = useHostConnections({ enabled: true });
  const sshHosts = remote.hosts.filter(
    (host) =>
      host.kind === "ssh-managed" &&
      connections.pairedHosts?.some(
        (paired) => paired.hostId === host.id && paired.environmentId === host.environmentId,
      ),
  );
  const shownAliases = sshHosts.map((host) => host.name).toSorted();
  const local = useLocalSshHosts(shownAliases.length > 0, shownAliases);
  const versions = useQuery({
    queryKey: SSH_HOST_VERSIONS_QUERY_KEY,
    queryFn: async ({ signal }) => {
      const result = await callRemoteAccess({ operation: "ssh-host-versions" }, { signal });
      return result.kind === "ssh-host-versions" ? result : undefined;
    },
    enabled: sshHosts.length > 0,
    retry: false,
    // A background update copy finishes on its own; check back while one runs.
    refetchInterval: (query) =>
      query.state.data?.hosts.some((entry) => entry.updating) ? 15_000 : false,
  });
  const [restarting, setRestarting] = useState<string | null>(null);

  const restart = async (host: AccountHost) => {
    const desktopVersion = versions.data?.desktopVersion ?? "";
    const confirmed = await (readNativeApi() ?? ensureNativeApi()).dialogs.confirm(
      t("settings:sshRestartConfirm", { value0: host.name, value1: desktopVersion }),
    );
    if (!confirmed) return;
    setRestarting(host.id);
    try {
      await callRemoteAccess({
        operation: "restart-ssh-host",
        hostId: host.id,
        environmentId: host.environmentId,
      });
      await connections.connect.mutateAsync({ hostId: host.id });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: t("settings:sshRestartFailed", { value0: host.name }),
        description: remoteAccessErrorMessage(cause, t("settings:sshSetupFailed")),
      });
    } finally {
      setRestarting(null);
      void versions.refetch();
    }
  };

  return (
    <>
      <SettingsListRow
        title={
          <span className="inline-flex items-center gap-2">
            {t("settings:sshHostsTitle")}
            <Badge variant="secondary" size="sm">
              {t("workspace:beta")}
            </Badge>
          </span>
        }
        description={t("settings:sshHostsDescription")}
        actions={
          <Button size="xs" shape="capsule" onClick={() => setOpen(true)}>
            {t("settings:sshAddHostButton")}
          </Button>
        }
      />
      {sshHosts.map((host) => (
        <SshHostRow
          key={host.id}
          host={host}
          destination={destinationLabel(local.data?.find((entry) => entry.alias === host.name))}
          connected={connections.connections.some((entry) => entry.hostId === host.id)}
          version={versions.data?.hosts.find((entry) => entry.hostId === host.id)}
          restarting={restarting === host.id}
          onRestart={() => void restart(host)}
        />
      ))}
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? <SshHostDialog onClose={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}

function SshHostRow({
  host,
  destination,
  connected,
  version,
  restarting,
  onRestart,
}: {
  host: AccountHost;
  destination: string | undefined;
  connected: boolean;
  version: SshHostVersion | undefined;
  restarting: boolean;
  onRestart: () => void;
}) {
  const { t } = useTranslation();
  const status = restarting
    ? t("settings:sshHostRestarting")
    : version?.updating
      ? t("settings:sshHostUpdating")
      : version?.updateReady
        ? t("settings:sshHostUpdateReady")
        : connected
          ? t("settings:sshHostConnected")
          : t("settings:sshHostNotConnected");
  return (
    <SettingsListRow
      leading={
        <StatusDot
          className={cn("size-2", connected ? "bg-success" : "bg-muted-foreground/40")}
          aria-hidden
        />
      }
      title={
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate">{host.name}</span>
          {destination ? (
            <span className="truncate font-mono text-ui-xs font-normal text-muted-foreground">
              {destination}
            </span>
          ) : null}
        </span>
      }
      actions={
        <>
          <span className="text-ui-sm text-muted-foreground">{status}</span>
          {version?.updateReady && !restarting ? (
            <Button size="xs" shape="capsule" variant="subtle" onClick={onRestart}>
              {t("settings:sshRestartToUpdate")}
            </Button>
          ) : null}
        </>
      }
    />
  );
}

function SshHostDialog({ onClose }: { readonly onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const computerNoun = isMacNavigatorPlatform() ? "Mac" : "computer";
  const local = useLocalSshHosts(true);
  const formId = useId();
  // undefined follows the first config host; null selects the free-form row.
  const [selected, setSelected] = useState<string | null | undefined>(undefined);
  const [other, setOther] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "choose" });
  const run = useRef<AbortController | null>(null);

  useEffect(() => () => run.current?.abort(), []);

  const hosts = local.data ?? [];
  const firstAlias = hosts[0]?.alias ?? null;
  const choice = selected === undefined ? firstAlias : selected;
  const alias = (choice === null ? other : choice).trim();
  const aliasValid = isSshHostTarget(alias);

  const problemFailure = (probe: SshProbe): Failure | undefined => {
    switch (probe.problem) {
      case undefined:
        return undefined;
      case "host-key-unknown":
        return {
          step: "connect",
          title: t("settings:sshProblemHostKeyUnknown", { value0: computerNoun, value1: alias }),
          detail: t("settings:sshProblemHostKeyUnknownDetail"),
          command: `ssh ${alias}`,
          untouched: true,
        };
      case "host-key-changed":
        return {
          step: "connect",
          title: t("settings:sshProblemHostKeyChanged", { value0: alias }),
          detail: t("settings:sshProblemHostKeyChangedDetail"),
          untouched: true,
        };
      case "auth":
        return {
          step: "connect",
          title: t("settings:sshProblemAuth", { value0: alias }),
          detail: t("settings:sshProblemAuthDetail"),
          command: `ssh -o BatchMode=yes ${alias} true`,
          untouched: true,
        };
      case "unreachable":
        return {
          step: "connect",
          title: t("settings:sshProblemUnreachable", { value0: alias }),
          detail: t("settings:sshProblemUnreachableDetail"),
          command: `ssh ${alias}`,
          untouched: true,
        };
      case "unsupported-os":
        return {
          step: "check",
          title: t("settings:sshProblemUnsupportedOs", { value0: alias }),
          detail: t("settings:sshProblemUnsupportedOsDetail", {
            value0: probe.system ?? t("settings:sshUnknownValue"),
          }),
          untouched: true,
        };
      case "unsupported-arch":
        return {
          step: "check",
          title: t("settings:sshProblemUnsupportedArch", { value0: alias }),
          detail: t("settings:sshProblemUnsupportedArchDetail", {
            value0: probe.arch ?? t("settings:sshUnknownValue"),
          }),
          untouched: true,
        };
      case "unsupported-libc":
        return {
          step: "check",
          title: t("settings:sshProblemUnsupportedLibc", { value0: alias }),
          detail: t("settings:sshProblemUnsupportedLibcDetail", {
            value0: probe.libc ?? t("settings:sshUnknownValue"),
          }),
          untouched: true,
        };
      case "missing-tools":
        return {
          step: "check",
          title: t("settings:sshProblemMissingTools", {
            value0: alias,
            value1: (probe.missing ?? []).join(", "),
          }),
          detail: t("settings:sshProblemMissingToolsDetail"),
          untouched: true,
        };
    }
  };

  const begin = () => {
    run.current?.abort();
    const controller = new AbortController();
    run.current = controller;
    return controller;
  };

  /** Copy the runtime, polling its progress so a long upload visibly moves. */
  const copyRuntime = (target: string, signal: AbortSignal, probe: SshProbe) =>
    pollWhile(
      callRemoteAccess({ operation: "copy-ssh-runtime", alias: target }, { signal }),
      async () => {
        const progress = await callRemoteAccess(
          { operation: "ssh-runtime-progress", alias: target },
          { signal },
        );
        if (signal.aborted || progress.kind !== "ssh-runtime-progress" || !progress.phase) return;
        setPhase((current) =>
          current.kind === "running" && current.step === "install"
            ? { kind: "running", step: "install", probe, progress }
            : current,
        );
      },
      1_000,
      signal,
    );

  /** Connect this window to a paired host. Retried alone when only this step failed. */
  const openHost = async (
    hostId: string,
    controller: AbortController,
    probe?: SshProbe,
    alreadyOpening = false,
  ) => {
    const { signal } = controller;
    const fallback = t("settings:sshSetupFailed");
    try {
      if (!alreadyOpening) setPhase({ kind: "running", step: "open", ...(probe ? { probe } : {}) });
      const hostsApi = readHostsApi();
      if (!hostsApi) throw new Error(fallback);
      const connection = await hostsApi.connect({ hostId });
      signal.throwIfAborted();
      await activateHost({
        hostId: connection.hostId,
        hostName: connection.hostName,
        wsPath: connection.wsPath,
        ...(connection.executionScope ? { executionScope: connection.executionScope } : {}),
      });
      await invalidateHostConnections(queryClient);
      if (!signal.aborted) onClose();
    } catch (cause) {
      if (signal.aborted) return;
      setPhase({
        kind: "failed",
        hostId,
        ...(probe ? { probe } : {}),
        failure: {
          step: "open",
          title: remoteAccessErrorMessage(cause, fallback),
          detail: t("settings:sshConnectFailedDetail"),
          untouched: false,
        },
      });
    } finally {
      if (run.current === controller) run.current = null;
    }
  };

  const start = async () => {
    if (!aliasValid || phase.kind === "running") return;
    const controller = begin();
    const { signal } = controller;
    const fallback = t("settings:sshSetupFailed");
    let step: StepId = "connect";
    let probe: SshProbe | undefined;
    const fail = (failure: Failure) => {
      if (!signal.aborted) setPhase({ kind: "failed", failure, ...(probe ? { probe } : {}) });
    };
    let hostId: string;
    try {
      setPhase({ kind: "running", step });
      const probed = await callRemoteAccess({ operation: "probe-ssh-host", alias }, { signal });
      if (probed.kind !== "ssh-probe") throw new Error(fallback);
      probe = probed;
      const problem = problemFailure(probed);
      if (problem) return fail(problem);

      step = "install";
      setPhase({ kind: "running", step, probe });
      const copied = await copyRuntime(alias, signal, probed);
      if (copied.kind !== "ssh-runtime-ready") throw new Error(fallback);

      step = "open";
      setPhase({ kind: "running", step, probe });
      const paired = await callRemoteAccess({ operation: "add-ssh-host", alias }, { signal });
      if (paired.kind !== "paired") throw new Error(fallback);
      hostId = paired.hostId;
      await Promise.all([
        invalidateHostConnections(queryClient),
        invalidateRemoteHosts(queryClient),
      ]);
    } catch (cause) {
      fail({
        step,
        title: remoteAccessErrorMessage(cause, fallback),
        untouched: step === "connect",
      });
      if (run.current === controller) run.current = null;
      return;
    }
    await openHost(hostId, controller, probe, true);
  };

  const retry = () => {
    if (phase.kind === "failed" && phase.hostId) void openHost(phase.hostId, begin(), phase.probe);
    else void start();
  };

  const cancel = () => {
    run.current?.abort();
    onClose();
  };

  const title =
    phase.kind === "choose"
      ? t("settings:sshAddHostTitle")
      : phase.kind === "running"
        ? t("settings:sshSettingUpTitle", { value0: alias })
        : phase.hostId
          ? t("settings:sshConnectFailedTitle", { value0: alias })
          : t("settings:sshSetupFailedTitle", { value0: alias });
  const description =
    phase.kind === "choose"
      ? t("settings:sshAddHostDescription")
      : phase.kind === "running"
        ? t("settings:sshSettingUpDescription")
        : phase.hostId
          ? t("settings:sshSetupDoneConnectFailed")
          : phase.failure.untouched
            ? t("settings:sshSetupNothingChanged")
            : t("settings:sshSetupFixAndRetry");

  return (
    <DialogPopup className="max-w-md">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {phase.kind === "choose" ? (
          <form
            id={formId}
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void start();
            }}
          >
            <SshHostPicker
              hosts={hosts}
              loading={local.isPending}
              choice={choice}
              other={other}
              onChoose={setSelected}
              onOtherChange={setOther}
            />
            {aliasValid ? (
              <p className="text-ui-sm text-muted-foreground">
                <code className="font-mono text-ui-xs text-foreground">ssh {alias}</code>{" "}
                {t("settings:sshHostRequirement")}
              </p>
            ) : null}
          </form>
        ) : (
          <SshSetupSteps phase={phase} computerNoun={computerNoun} />
        )}
      </DialogPanel>
      <DialogFooter>
        {phase.kind === "choose" ? (
          <>
            <Button shape="capsule" variant="subtle" onClick={onClose}>
              {t("settings:sshCancel")}
            </Button>
            <Button shape="capsule" type="submit" form={formId} disabled={!aliasValid}>
              {aliasValid ? t("settings:sshSetUpHost", { value0: alias }) : t("settings:sshSetUp")}
            </Button>
          </>
        ) : phase.kind === "running" ? (
          <Button shape="capsule" variant="subtle" onClick={cancel}>
            {t("settings:sshCancel")}
          </Button>
        ) : (
          <>
            <Button shape="capsule" variant="subtle" onClick={() => setPhase({ kind: "choose" })}>
              {t("settings:sshBack")}
            </Button>
            <Button shape="capsule" onClick={retry}>
              {t("settings:sshTryAgain")}
            </Button>
          </>
        )}
      </DialogFooter>
    </DialogPopup>
  );
}

/** Radio list of SSH config hosts plus a free-form row; `choice === null` selects the free-form row. */
function SshHostPicker({
  hosts,
  loading,
  choice,
  other,
  onChoose,
  onOtherChange,
}: {
  hosts: readonly SshHostEntry[];
  loading: boolean;
  choice: string | null;
  other: string;
  onChoose: (alias: string | null) => void;
  onOtherChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  const otherRef = useRef<HTMLInputElement>(null);
  const options: readonly (string | null)[] = [...hosts.map((host) => host.alias), null];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    // In the text field only ArrowUp leaves it, back to the last config host.
    if (event.target === otherRef.current && (event.key === "ArrowDown" || hosts.length === 0))
      return;
    event.preventDefault();
    const index = options.indexOf(choice);
    const next =
      options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]!;
    onChoose(next);
    const root = event.currentTarget;
    requestAnimationFrame(() => {
      if (next === null) otherRef.current?.focus();
      else root.querySelector<HTMLElement>(`[data-ssh-alias="${CSS.escape(next)}"]`)?.focus();
    });
  };

  return (
    <div className="space-y-2">
      <p id={labelId} className="text-ui-sm font-medium text-muted-foreground">
        {loading
          ? t("settings:sshHostsLoading")
          : hosts.length === 0
            ? t("settings:sshNoConfigHosts")
            : t("settings:sshHostsFromConfig")}
      </p>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        onKeyDown={onKeyDown}
        className="flex flex-col gap-0.5 rounded-2xl border border-[color:var(--color-border)] p-1"
      >
        {hosts.map((host) => {
          const checked = choice === host.alias;
          const destination = destinationLabel(host);
          return (
            <button
              key={host.alias}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              data-ssh-alias={host.alias}
              onClick={() => onChoose(host.alias)}
              className={cn(
                "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                checked ? "bg-accent" : "hover:bg-accent/60",
              )}
            >
              <RadioMark checked={checked} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium text-foreground">
                  {host.alias}
                </span>
                {destination ? (
                  <span className="block truncate font-mono text-ui-xs text-muted-foreground">
                    {destination}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
        {hosts.length > 0 ? (
          <div className="mx-1 my-0.5 h-px bg-[color:var(--color-border)]" />
        ) : null}
        <label className="flex w-full items-center gap-3 rounded-xl px-3 py-1.5">
          <RadioMark checked={choice === null} />
          <Input
            ref={otherRef}
            size="sm"
            value={other}
            placeholder={t("settings:sshOtherHost")}
            aria-label={t("settings:sshOtherHost")}
            autoComplete="off"
            spellCheck={false}
            maxLength={128}
            className="flex-1 font-mono"
            tabIndex={choice === null ? 0 : -1}
            // Not onFocus: the dialog's initial focus must not steal the selection.
            onClick={() => onChoose(null)}
            onChange={(event) => {
              onChoose(null);
              onOtherChange(event.target.value);
            }}
          />
        </label>
      </div>
    </div>
  );
}

function RadioMark({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-full",
        checked ? "bg-primary" : "border-[1.5px] border-muted-foreground/40",
      )}
    >
      {checked ? <span className="size-1.5 rounded-full bg-primary-foreground" /> : null}
    </span>
  );
}

function SshSetupSteps({
  phase,
  computerNoun,
}: {
  phase: Exclude<Phase, { kind: "choose" }>;
  computerNoun: string;
}) {
  const { t } = useTranslation();
  const current = phase.kind === "running" ? phase.step : phase.failure.step;
  const currentIndex = STEPS.indexOf(current);
  const probe = phase.probe;
  const stateOf = (step: StepId): StepState => {
    const index = STEPS.indexOf(step);
    if (index < currentIndex) return "done";
    if (index > currentIndex) return "pending";
    return phase.kind === "failed" ? "failed" : "active";
  };
  const hostFacts = [probe?.osName, probe?.arch].filter(Boolean).join(" · ");
  const copy = copyProgressLabel(phase.kind === "running" ? phase.progress : undefined, t);
  const label: Record<StepId, string> = {
    connect: t("settings:sshStepConnect"),
    check: t("settings:sshStepCheck"),
    install: probe?.installed ? t("settings:sshStepStart") : t("settings:sshStepInstall"),
    open: t("settings:sshStepOpen", { value0: computerNoun }),
  };

  return (
    <ol className="flex flex-col" aria-live="polite">
      {STEPS.map((step) => {
        const state = stateOf(step);
        const failure = state === "failed" && phase.kind === "failed" ? phase.failure : undefined;
        return (
          <li key={step} className="flex items-start gap-3 py-2">
            <StepMark state={state} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <span
                  className={cn(
                    "text-ui",
                    state === "pending" && "text-muted-foreground",
                    (state === "active" || state === "failed") && "font-medium text-foreground",
                  )}
                >
                  {failure ? failure.title : label[step]}
                </span>
                {step === "check" && state === "done" && hostFacts ? (
                  <span className="shrink-0 text-ui-sm text-muted-foreground">{hostFacts}</span>
                ) : null}
                {step === "install" && state === "active" && copy ? (
                  <span
                    className="shrink-0 text-ui-sm text-muted-foreground tabular-nums"
                    title={copy.label}
                  >
                    {copy.short}
                  </span>
                ) : null}
              </div>
              {step === "install" && state === "active" && copy?.percent !== undefined ? (
                <UsageProgressTrack
                  label={copy.label}
                  remainingPercent={copy.percent}
                  className="h-1"
                  fillClassName="bg-foreground"
                  markerClassName=""
                />
              ) : null}
              {step === "install" && state === "active" && !probe?.installed ? (
                <p className="text-ui-sm text-muted-foreground">
                  {t("settings:sshStepInstallNote", { value0: computerNoun })}
                </p>
              ) : null}
              {failure?.detail ? (
                <p className="text-ui-sm text-muted-foreground">{failure.detail}</p>
              ) : null}
              {failure?.command ? <CommandLine command={failure.command} /> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const MEGABYTE = 1024 * 1024;

/** "12 of 61 MB" beside the step and "Downloading · 12 of 61 MB" for the bar's name. */
function copyProgressLabel(
  progress: CopyProgress | undefined,
  t: ReturnType<typeof useTranslation>["t"],
): { readonly short: string; readonly label: string; readonly percent?: number } | undefined {
  if (!progress?.phase) return undefined;
  const phaseLabel =
    progress.phase === "download" ? t("settings:sshCopyDownloading") : t("settings:sshCopyCopying");
  if (!progress.totalBytes) return { short: phaseLabel, label: phaseLabel };
  const amount = t("settings:sshCopyAmount", {
    value0: Math.round(progress.doneBytes / MEGABYTE),
    value1: Math.max(1, Math.round(progress.totalBytes / MEGABYTE)),
  });
  return {
    short: amount,
    label: t("settings:sshCopyProgress", { value0: phaseLabel, value1: amount }),
    percent: (progress.doneBytes / progress.totalBytes) * 100,
  };
}

function StepMark({ state }: { state: StepState }): ReactNode {
  if (state === "active") return <Spinner className="mt-px size-4.5 shrink-0 text-foreground" />;
  if (state === "pending")
    return (
      <span
        aria-hidden
        className="mt-px size-4.5 shrink-0 rounded-full border-[1.5px] border-dashed border-muted-foreground/60"
      />
    );
  return (
    <span
      aria-hidden
      className={cn(
        "mt-px flex size-4.5 shrink-0 items-center justify-center rounded-full text-white",
        state === "done" ? "bg-success" : "bg-destructive",
      )}
    >
      {state === "done" ? <CheckIcon className="size-3" /> : <XIcon className="size-3" />}
    </span>
  );
}

function CommandLine({ command }: { command: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl bg-muted py-1.5 pr-1.5 pl-3">
      <code className="truncate font-mono text-ui-xs text-foreground">{command}</code>
      <CopyTextButton text={command} label={t("settings:sshCommandLabel")} iconOnly />
    </div>
  );
}
