import type { ProviderKind } from "@synara/contracts";
import type { CSSProperties, ReactNode } from "react";

import { useTranslation } from "~/i18n";
import {
  AlignHorizontalCenterIcon,
  ArrowUpIcon,
  CheckIcon,
  LoaderCircleIcon,
  MinusIcon,
  NewThreadIcon,
  PlusIcon,
} from "~/lib/icons";
import { cn } from "~/lib/utils";
import { AnnouncementBackdrop, DEVICE_SHADOW_CLASS_NAME } from "../AnnouncementBackdrop";
import { ProviderIcon } from "../ProviderIcon";
import "./infinityIntroHero.css";

const COLUMNS = [-3, -2, -1, 0, 1, 2, 3] as const;
const ROWS = [-1, 0, 1] as const;
const PROVIDERS = ["claudeAgent", "codex", "opencode", "cursor"] as const;
const WAITING_COLUMN = 2;

const NAMED_PANES: Readonly<Record<number, { provider: ProviderKind; titleKey: string }>> = {
  [-1]: { provider: "codex", titleKey: "onboarding:stageTaskRateLimit" },
  0: { provider: "claudeAgent", titleKey: "onboarding:stageTaskFixAuth" },
  1: { provider: "codex", titleKey: "onboarding:stageLoginWorks" },
  [WAITING_COLUMN]: { provider: "opencode", titleKey: "onboarding:stageTaskSeed" },
};

export function InfinityIntroHero() {
  const { t } = useTranslation();
  return (
    <div
      className="infinity-intro absolute inset-0 overflow-hidden select-none"
      data-testid="infinity-intro-hero"
    >
      <AnnouncementBackdrop />
      <div className="infinity-intro__world">
        {ROWS.map((row) =>
          COLUMNS.map((column) => <ScenePane key={`${column}:${row}`} column={column} row={row} />),
        )}
      </div>
      <div
        className={cn(
          "absolute bottom-3 left-1/2 flex h-8 -translate-x-1/2 items-center gap-2 rounded-full bg-popover px-3 text-ui-2xs text-foreground ring-1 ring-foreground/10",
          DEVICE_SHADOW_CLASS_NAME,
        )}
      >
        <NewThreadIcon className="size-3.5 shrink-0" />
        <AlignHorizontalCenterIcon className="size-3.5 shrink-0" />
        <span className="h-3.5 w-px shrink-0 bg-border" />
        <span className="relative h-4 w-36 overflow-hidden text-muted-foreground">
          <DockLine className="infinity-intro__on-first">
            {t("workspace:infinityReplyIn", { value0: t("onboarding:stageTaskFixAuth") })}
          </DockLine>
          <DockLine className="infinity-intro__dock-second">
            {t("workspace:infinityReplyIn", { value0: t("onboarding:stageTaskSeed") })}
          </DockLine>
          <DockLine className="infinity-intro__dock-typed text-foreground">
            {t("workspace:infinityIntroReply")}
          </DockLine>
        </span>
        <span className="h-3.5 w-px shrink-0 bg-border" />
        <MinusIcon className="size-3 shrink-0 text-muted-foreground" />
        <span className="relative h-4 w-8 tabular-nums">
          <DockLine className="infinity-intro__zoom-near text-center">100%</DockLine>
          <DockLine className="infinity-intro__zoom-far text-center">50%</DockLine>
        </span>
        <PlusIcon className="size-3 shrink-0 text-muted-foreground" />
      </div>
    </div>
  );
}

function DockLine({ className, children }: { className: string; children: ReactNode }) {
  return <span className={cn("absolute inset-0 truncate leading-4", className)}>{children}</span>;
}

function ScenePane({ column, row }: { column: number; row: number }) {
  const { t } = useTranslation();
  const named = row === 0 ? NAMED_PANES[column] : undefined;
  const variant = column + row * 2 + 5;
  const provider = named?.provider ?? PROVIDERS[variant % PROVIDERS.length]!;
  const waiting = row === 0 && column === WAITING_COLUMN;
  return (
    <div
      className="infinity-intro__pane bg-background text-foreground"
      style={{ "--column": column, "--row": row } as CSSProperties}
    >
      {row === 0 && column === 0 ? (
        <span className="infinity-intro__ring infinity-intro__on-first" />
      ) : null}
      {waiting ? <span className="infinity-intro__ring infinity-intro__on-second" /> : null}
      <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border/60 px-2.5 text-ui-2xs">
        <ProviderIcon provider={provider} className="size-3 shrink-0" />
        {named ? (
          <span className="min-w-0 flex-1 truncate font-medium">{t(named.titleKey)}</span>
        ) : (
          <span className="h-1.5 w-3/5 rounded-full bg-foreground/25" />
        )}
        <span className="relative ms-auto flex size-3 shrink-0 items-center justify-center">
          {waiting ? (
            <>
              <span className="infinity-intro__waiting absolute inset-0 flex items-center justify-center">
                <span className="scene-halo absolute inset-0 rounded-full border border-warning" />
                <span className="size-2 rounded-full bg-warning" />
              </span>
              <span className="infinity-intro__working absolute inset-0">
                <WorkingIcon />
              </span>
            </>
          ) : variant % 3 !== 0 ? (
            <CheckIcon className="size-3 text-success" />
          ) : (
            <WorkingIcon />
          )}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 px-2.5 pt-2.5">
        {waiting ? <WaitingBody /> : <FillerBody variant={variant} />}
      </div>
      <div className="mx-2 mb-2 flex h-7 shrink-0 items-center rounded-[10px] border border-border ps-2 pe-1">
        <span className="h-1 w-12 rounded-full bg-foreground/10" />
        <span className="ms-auto flex size-4.5 items-center justify-center rounded-full bg-foreground/80 text-background">
          <ArrowUpIcon className="size-3" />
        </span>
      </div>
    </div>
  );
}

function WorkingIcon() {
  return (
    <LoaderCircleIcon className="size-3 text-sky-500 motion-safe:animate-spin dark:text-sky-400" />
  );
}

function WaitingBody() {
  const { t } = useTranslation();
  return (
    <>
      <Lines widths={["82%", "54%"]} />
      <p className="m-0 text-ui-2xs leading-snug">{t("onboarding:stageAgentMessage")}</p>
      <span className="infinity-intro__reply ms-auto rounded-[10px] bg-foreground/8 px-2 py-1 text-ui-2xs">
        {t("workspace:infinityIntroReply")}
      </span>
    </>
  );
}

function FillerBody({ variant }: { variant: number }) {
  const code = (
    <span className="flex flex-col gap-1.5 rounded-lg bg-foreground/5 p-2">
      <span className="h-1 w-3/5 rounded-full bg-sky-500/50" />
      <span className="h-1 w-4/5 rounded-full bg-foreground/15" />
      <span className="h-1 w-2/5 rounded-full bg-success/60" />
    </span>
  );
  const diff = (
    <span className="flex flex-col gap-1">
      <span className="h-2.5 rounded bg-destructive/15" />
      <span className="h-2.5 rounded bg-success/20" />
      <span className="h-2.5 w-4/5 rounded bg-success/20" />
    </span>
  );
  return (
    <>
      <span className="ms-auto flex h-5 w-3/5 shrink-0 items-center rounded-[10px] bg-foreground/8 px-2">
        <span className="h-1 w-full rounded-full bg-foreground/20" />
      </span>
      <Lines widths={variant % 2 === 0 ? ["92%", "78%", "46%"] : ["86%", "60%"]} />
      {variant % 2 === 0 ? code : diff}
      <Lines widths={variant % 2 === 0 ? ["70%"] : ["94%", "72%"]} />
    </>
  );
}

function Lines({ widths }: { widths: readonly string[] }) {
  return (
    <span className="flex flex-col gap-1.5">
      {widths.map((width) => (
        <span key={width} className="h-1 rounded-full bg-foreground/12" style={{ width }} />
      ))}
    </span>
  );
}
