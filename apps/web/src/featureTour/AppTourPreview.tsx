import type { CSSProperties, ReactNode } from "react";

import { DIALOG_HERO_ITEM_SHADOW_CLASS_NAME } from "~/components/DialogHeroBand";
import { ProviderIcon } from "~/components/ProviderIcon";
import { useTranslation } from "~/i18n";
import {
  ArrowUpIcon,
  CheckIcon,
  ClockIcon,
  CursorIcon,
  GitPullRequestIcon,
  HomeIcon,
  InboxIcon,
  InfinityIcon,
  LoaderCircleIcon,
  NewThreadIcon,
  TasksIcon,
} from "~/lib/icons";
import { cn } from "~/lib/utils";
import { VISIBLE_PROVIDER_DESCRIPTORS } from "../betaFeatures";
import type { AppTourStepId } from "./content";
import "./infinityTourPreview.css";

const CARD_CLASS_NAME = cn(
  "rounded-xl border border-border bg-popover text-foreground",
  DIALOG_HERO_ITEM_SHADOW_CLASS_NAME,
);

export function AppTourPreview(props: { readonly step: AppTourStepId }) {
  return (
    <div className="scene-rise w-[248px]">
      {props.step === "newThread" ? <NewThreadPreview /> : null}
      {props.step === "activity" ? <ActivityPreview /> : null}
      {props.step === "tasks" ? <TasksPreview /> : null}
      {props.step === "inbox" ? <InboxPreview /> : null}
      {props.step === "pullRequests" ? <ReviewPreview /> : null}
      {props.step === "infinityOpen" ? <InfinityOpenPreview /> : null}
      {props.step === "infinityAdd" ? <InfinityAddPreview /> : null}
      {props.step === "infinityMove" ? <InfinityMovePreview /> : null}
    </div>
  );
}

function SkeletonLine(props: { readonly className?: string }) {
  return <span className={cn("block h-1.5 rounded-full bg-foreground/10", props.className)} />;
}

function NewThreadPreview() {
  const agents = VISIBLE_PROVIDER_DESCRIPTORS.slice(0, 3);
  return (
    <div className={cn("flex flex-col gap-3 p-3", CARD_CLASS_NAME)}>
      <div className="flex flex-col gap-1.5 pt-0.5">
        <SkeletonLine className="w-4/5" />
        <SkeletonLine className="w-1/2" />
      </div>
      <div className="flex items-center gap-2">
        <span className="relative h-6 w-28 overflow-hidden rounded-full bg-secondary">
          {agents.map((agent, index) => (
            <span
              key={agent.kind}
              className="scene-cycle absolute inset-0 flex items-center gap-1.5 px-2 text-ui-timestamp font-medium"
              style={{ animationDelay: `${index * 1.6}s` }}
            >
              <ProviderIcon provider={agent.kind} className="size-3.5 shrink-0" />
              <span className="truncate">{agent.displayName}</span>
            </span>
          ))}
        </span>
        <span className="ms-auto flex size-6 items-center justify-center rounded-full bg-foreground text-background">
          <ArrowUpIcon className="size-3.5" />
        </span>
      </div>
    </div>
  );
}

const SAMPLE_TASKS = [
  { key: "onboarding:stageTaskSeed", provider: "opencode" },
  { key: "onboarding:stageTaskRateLimit", provider: "codex" },
  { key: "onboarding:stageTaskFixAuth", provider: "claudeAgent" },
] as const;

function Row(props: {
  readonly leading: ReactNode;
  readonly children: ReactNode;
  readonly trailing?: ReactNode;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  return (
    <span
      className={cn("flex items-center gap-2 rounded-lg px-2 py-1.5", props.className)}
      style={props.style}
    >
      <span className="flex size-3.5 shrink-0 items-center justify-center">{props.leading}</span>
      <span className="min-w-0 flex-1 truncate text-ui-timestamp">{props.children}</span>
      {props.trailing}
    </span>
  );
}

function ActivityPreview() {
  const { t } = useTranslation();
  const [waiting, running, done] = SAMPLE_TASKS;
  return (
    <div className={cn("flex flex-col gap-0.5 p-1.5", CARD_CLASS_NAME)}>
      <Row
        className="bg-warning/8 font-medium"
        leading={
          <span className="relative flex size-2">
            <span className="scene-halo absolute -inset-1 rounded-full border border-warning" />
            <span className="size-2 rounded-full bg-warning" />
          </span>
        }
        trailing={<ProviderIcon provider={waiting.provider} className="size-3 shrink-0" />}
      >
        {t(waiting.key)}
      </Row>
      <Row
        leading={
          <span className="relative flex size-3.5 items-center justify-center">
            <LoaderCircleIcon className="scene-settle-out absolute size-3.5 text-sky-500 motion-safe:animate-spin dark:text-sky-400" />
            <CheckIcon className="scene-settle-in absolute size-3.5 text-success" />
          </span>
        }
        trailing={<ProviderIcon provider={running.provider} className="size-3 shrink-0" />}
      >
        {t(running.key)}
      </Row>
      <Row
        className="text-muted-foreground"
        leading={<CheckIcon className="size-3.5 text-success" />}
        trailing={<ProviderIcon provider={done.provider} className="size-3 shrink-0" />}
      >
        {t(done.key)}
      </Row>
    </div>
  );
}

function TasksPreview() {
  const { t } = useTranslation();
  const [first, second, third] = SAMPLE_TASKS;
  const box = "size-3.5 rounded-full border border-[color:var(--color-border-heavy)]";
  return (
    <div className={cn("flex flex-col gap-0.5 p-1.5", CARD_CLASS_NAME)}>
      <span className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-ui-timestamp font-medium text-muted-foreground">
        <TasksIcon className="size-3.5" />
        {t("chat:tasks")}
      </span>
      <Row
        leading={
          <span className="relative flex size-3.5">
            <span className={cn("absolute inset-0", box)} />
            <span className="scene-settle-in absolute inset-0 flex items-center justify-center rounded-full bg-success text-white">
              <CheckIcon className="size-2.5" />
            </span>
          </span>
        }
      >
        {t(third.key)}
      </Row>
      <Row
        className="bg-sky-500/8 dark:bg-sky-400/10"
        leading={<span className={box} />}
        trailing={
          <span className="relative flex size-4 items-center justify-center">
            <span className="scene-halo absolute -inset-1 rounded-full border border-sky-500 dark:border-sky-400" />
            <ProviderIcon provider={second.provider} className="size-3.5" />
          </span>
        }
      >
        {t(second.key)}
      </Row>
      <Row leading={<span className={box} />}>{t(first.key)}</Row>
    </div>
  );
}

function InboxPreview() {
  const cards = [
    {
      id: "today",
      icon: TasksIcon,
      tone: "text-sky-500 dark:text-sky-400",
      tilt: "-rotate-3",
      width: "w-3/4",
    },
    {
      id: "review",
      icon: GitPullRequestIcon,
      tone: "text-success",
      tilt: "rotate-0",
      width: "w-2/3",
    },
    { id: "recap", icon: ClockIcon, tone: "text-warning", tilt: "rotate-3", width: "w-1/2" },
  ] as const;
  return (
    <div className="flex items-center justify-center gap-2">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground text-background">
        <InboxIcon className="size-4.5" />
      </span>
      {cards.map((card, index) => {
        const Icon = card.icon;
        return (
          <span
            key={card.id}
            className={cn("scene-rise", card.tilt)}
            style={{ animationDelay: `${120 + index * 110}ms` }}
          >
            <span
              className={cn("scene-float flex w-16 flex-col gap-2 p-2", CARD_CLASS_NAME)}
              style={{ animationDelay: `${index * -1.8}s` }}
            >
              <Icon className={cn("size-3.5", card.tone)} />
              <SkeletonLine className={card.width} />
              <SkeletonLine className="w-full" />
            </span>
          </span>
        );
      })}
    </div>
  );
}

function ReviewPreview() {
  const { t } = useTranslation();
  return (
    <div className={cn("flex flex-col gap-1.5 p-2.5 text-ui-timestamp", CARD_CLASS_NAME)}>
      <span className="flex items-center gap-1.5 font-medium">
        <GitPullRequestIcon className="size-3.5 shrink-0 text-success" />
        <span className="truncate">{t("onboarding:dashboardPolish")}</span>
      </span>
      <span className="truncate rounded bg-success/10 px-1.5 py-0.5 text-success">
        {t("onboarding:addTheEmptyState")}
      </span>
      <span className="truncate rounded bg-destructive/10 px-1.5 py-0.5 text-destructive">
        {t("onboarding:removeThePlaceholder")}
      </span>
      <span className="flex items-center gap-1.5 pt-0.5 text-muted-foreground">
        <ProviderIcon provider="claudeAgent" className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("onboarding:askAnAgentToReview")}</span>
        <span className="relative flex size-3 shrink-0 items-center justify-center">
          <LoaderCircleIcon className="scene-settle-out absolute size-3 motion-safe:animate-spin" />
          <CheckIcon className="scene-settle-in absolute size-3 text-success" />
        </span>
      </span>
    </div>
  );
}

function InfinityTile(props: { readonly selected?: boolean; readonly className?: string }) {
  return (
    <span
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border bg-popover p-2",
        props.selected
          ? "border-[color:var(--info)] ring-2 ring-[color:var(--info)]/25"
          : "border-border",
        props.className,
      )}
    >
      <span className="flex items-center gap-1">
        <span className="size-1.5 shrink-0 rounded-full bg-sky-500 dark:bg-sky-400" />
        <SkeletonLine className="w-3/5 bg-foreground/25" />
      </span>
      <SkeletonLine className="ms-auto w-1/2" />
      <SkeletonLine className="w-full" />
      <SkeletonLine className="w-4/5" />
    </span>
  );
}

function InfinityOpenPreview() {
  const railIcon = "flex size-7 items-center justify-center rounded-lg";
  return (
    <div className={cn("flex h-28 overflow-hidden", CARD_CLASS_NAME)}>
      <span className="flex w-11 shrink-0 flex-col items-center gap-1 border-e border-border pt-2 text-muted-foreground">
        <span className={railIcon}>
          <HomeIcon className="size-4" />
        </span>
        <span className={cn(railIcon, "relative bg-secondary text-foreground")}>
          <InfinityIcon className="size-4" />
          <CursorIcon className="infinity-tour-cursor absolute -end-2 -bottom-2 size-4 fill-foreground text-popover" />
        </span>
        <span className={railIcon}>
          <InboxIcon className="size-4" />
        </span>
      </span>
      <span className="flex min-w-0 flex-1 gap-2 bg-muted/60 py-3 ps-3">
        {[0, 1, 2].map((index) => (
          <span
            key={index}
            className="scene-rise flex shrink-0"
            style={{ animationDelay: `${520 + index * 110}ms` }}
          >
            <InfinityTile selected={index === 0} className="w-18" />
          </span>
        ))}
      </span>
    </div>
  );
}

function InfinityAddPreview() {
  const { t } = useTranslation();
  return (
    <div className="relative h-28">
      <div className={cn("absolute start-0 top-0 w-40 p-1.5", CARD_CLASS_NAME)}>
        <Row
          className="bg-secondary font-medium"
          leading={<ProviderIcon provider="claudeAgent" className="size-3.5" />}
        >
          {t("onboarding:stageTaskFixAuth")}
        </Row>
        <Row leading={<ProviderIcon provider="codex" className="size-3.5" />}>
          {t("onboarding:stageTaskRateLimit")}
        </Row>
      </div>
      <div
        className={cn("scene-rise absolute start-20 top-9 z-10 w-40 p-1", CARD_CLASS_NAME)}
        style={{ animationDelay: "260ms" }}
      >
        <Row
          className="relative bg-secondary font-medium"
          leading={<InfinityIcon className="size-3.5" />}
          trailing={
            <CursorIcon className="absolute end-2 -bottom-2 size-4 fill-foreground text-popover" />
          }
        >
          {t("workspace:infinityOpenIn")}
        </Row>
      </div>
      <span
        className={cn(
          "scene-rise absolute start-1/2 bottom-0 flex h-7 -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-popover px-3 text-ui-timestamp",
          DIALOG_HERO_ITEM_SHADOW_CLASS_NAME,
        )}
        style={{ animationDelay: "480ms" }}
      >
        <NewThreadIcon className="size-3.5" />
        {t("chat:sections_newThread")}
      </span>
    </div>
  );
}

function InfinityMovePreview() {
  const { t } = useTranslation();
  return (
    <div className={cn("flex h-28 flex-col overflow-hidden", CARD_CLASS_NAME)}>
      <span className="flex h-7 shrink-0 items-center justify-center gap-1 text-ui-timestamp">
        <span className="rounded-full bg-secondary px-2 py-0.5 font-medium">
          {t("workspace:infinityDesktopName", { value0: 1 })}
        </span>
        <span className="px-2 py-0.5 text-muted-foreground">
          {t("workspace:infinityDesktopName", { value0: 2 })}
        </span>
      </span>
      <span className="relative flex-1 overflow-hidden bg-muted/60">
        <span className="infinity-tour-zoom absolute start-1/2 top-1/2 grid w-max grid-cols-5 gap-2">
          {Array.from({ length: 15 }, (_, index) => (
            <InfinityTile key={index} selected={index === 7} className="h-20 w-18" />
          ))}
        </span>
      </span>
    </div>
  );
}
