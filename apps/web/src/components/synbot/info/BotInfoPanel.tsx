// FILE: BotInfoPanel.tsx
// Purpose: A bot's info panel, docked on the right of its chat (the name pill in the chat's top
//          strip opens and closes it): a gear that opens the bot's settings sheet (BotSheet via
//          useBotEditor), Close, the bot's face and name, then Activity | Library.
//          Activity: the bot's watches, then what it did (tasks, hand-offs, its watches' runs),
//          each row opening its task, the other bot's chat or the watch. Library: the images,
//          links and files of its chat, searchable, filtered by kind and sorted, in "This week"
//          and "Older" cards with Show more. The rules are botInfo.logic.ts's.
//          It slides open with the disclosure width motion (disclosureMotion.ts) and keeps its
//          content through the closing slide only.
// Layer: SynBot info UI
// Exports: BotInfoPanel

import type { AutomationDefinition, Bot, ThreadId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

import { useNowMs } from "~/hooks/useNowMs";
import { useRadioGroupKeyboardNav } from "~/hooks/useRadioGroupKeyboardNav";
import { useTranslation } from "~/i18n";
import { formatCadenceLong } from "~/lib/automationForm";
import { flashMessageRow } from "~/lib/flashMessageRow";
import {
  DISCLOSURE_CLEANUP_BUFFER_MS,
  DISCLOSURE_TRANSITION_MS,
  disclosureWidthClassName,
} from "~/lib/disclosureMotion";
import { CameraIcon, EyeIcon, FileIcon, ListChecksIcon, SortIcon } from "~/lib/icons";
import { openExternalLink } from "~/lib/linkChips";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";
import { RunStatusIndicator, runStatusLabel, useAutomations } from "~/routes/-automations.shared";
import { useStore } from "~/store";
import { createThreadSelector } from "~/storeSelectors";
import { botByThreadId, tasksForBot } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";

import { SiteFavicon } from "../../SiteFavicon";
import { BotFace, botMood } from "../BotFace";
import { botWatches } from "../editor/botEditor.logic";
import { useBotEditor } from "../editor/botEditorStore";
import { Icon } from "../kit/Icon";
import { IconButton, TextField } from "../kit/controls";
import { useOpenTask } from "../synbotNav";
import { useOpenThreadLink } from "../thread/chatLinks";
import { delegationStateKey, taskStateKey } from "../thread/stateWords";
import { useBotAnswering } from "../thread/useBotThread";
import {
  botActivity,
  filterLibrary,
  groupByTime,
  LIBRARY_FILTERS,
  libraryItems,
  type ActivityItem,
  type LibraryFilter,
  type LibraryItem,
  type SortOrder,
  type TimeGroup,
} from "./botInfo.logic";
import "./botInfo.css";

type View = "activity" | "library";
const VIEWS: readonly View[] = ["activity", "library"];

/** Rows a card shows before Show more, and how many more each press adds. */
const CARD_PAGE = 5;
const MORE_PAGE = 10;
/** Relative times ("2h ago") refresh this often. */
const TIME_TICK_MS = 60_000;

const VIEW_LABEL: Record<View, string> = {
  activity: "synbot:infoActivity",
  library: "synbot:infoLibrary",
};
const FILTER_LABEL: Record<LibraryFilter, string> = {
  all: "synbot:infoFilterAll",
  media: "synbot:infoFilterMedia",
  link: "synbot:infoFilterLinks",
  file: "synbot:infoFilterFiles",
};
const GROUP_LABEL: Record<TimeGroup<unknown>["key"], string> = {
  week: "synbot:infoThisWeek",
  older: "synbot:infoOlder",
};

/** True while `open`, and on through the closing slide, so the content does not vanish first. */
function usePresent(open: boolean): boolean {
  const [present, setPresent] = useState(open);
  // Opening shows the content at once (state adjusted while rendering, not in an effect).
  if (open && !present) setPresent(true);
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(
      () => setPresent(false),
      DISCLOSURE_TRANSITION_MS + DISCLOSURE_CLEANUP_BUFFER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [open]);
  return open || present;
}

export function BotInfoPanel({
  bot,
  open,
  onClose,
}: {
  readonly bot: Bot;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const present = usePresent(open);
  return (
    <aside
      className={disclosureWidthClassName(open, "w-(--bot-info-width)", "bot-info")}
      aria-label={t("synbot:aboutBot", { name: bot.name })}
      aria-hidden={!open}
      inert={!open}
    >
      {present ? <BotInfoBody bot={bot} onClose={onClose} /> : null}
    </aside>
  );
}

function BotInfoBody({ bot, onClose }: { readonly bot: Bot; readonly onClose: () => void }) {
  const { t } = useTranslation();
  const openEdit = useBotEditor((store) => store.openEdit);
  const answering = useBotAnswering(bot.threadId);
  const [view, setView] = useState<View>("activity");
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };
  return (
    <div className="bot-info__inner" onKeyDown={keyDown}>
      <div className="bot-info__bar">
        <IconButton
          icon="settings"
          label={t("synbot:infoSettings")}
          onClick={() => openEdit(bot.id)}
        />
        <IconButton icon="close" label={t("synbot:infoClose")} onClick={onClose} />
      </div>
      <div className="bot-info__scroll">
        <div className="bot-info__head">
          <BotFace bot={bot} size={88} mood={answering ? "working" : botMood(bot.status)} />
          <h2 className="bot-info__name">{bot.name}</h2>
          <PillGroup
            label={t("synbot:infoView")}
            tone="soft"
            values={VIEWS}
            value={view}
            onValueChange={setView}
            labelOf={(value) => t(VIEW_LABEL[value])}
          />
        </div>
        {view === "library" ? <LibraryView bot={bot} /> : <ActivityView bot={bot} />}
      </div>
    </div>
  );
}

/** A row of pill radios: "soft" picks with a grey pill (the views), "solid" with the text's
 * color (the Library's kinds). Arrow keys move the choice (useRadioGroupKeyboardNav). */
function PillGroup<Value extends string>({
  label,
  tone,
  values,
  value,
  onValueChange,
  labelOf,
}: {
  readonly label: string;
  readonly tone: "soft" | "solid";
  readonly values: readonly Value[];
  readonly value: Value;
  readonly onValueChange: (value: Value) => void;
  readonly labelOf: (value: Value) => string;
}) {
  const itemProps = useRadioGroupKeyboardNav({ values, value, onValueChange });
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={`bot-info__pills bot-info__pills--${tone}`}
    >
      {values.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={option === value}
          className="bot-info__pill"
          onClick={() => onValueChange(option)}
          {...itemProps(option)}
        >
          {labelOf(option)}
        </button>
      ))}
    </div>
  );
}

/** A rounded card of rows, the first few shown and the rest behind Show more. */
function RowCard<Item extends { readonly id: string }>({
  title,
  items,
  renderRow,
}: {
  readonly title: string;
  readonly items: readonly Item[];
  readonly renderRow: (item: Item) => ReactNode;
}) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(CARD_PAGE);
  return (
    <section className="bot-info__group">
      <h3 className="bot-info__group-title">{title}</h3>
      <div className="bot-info__card">
        <ul className="bot-info__rows">
          {items.slice(0, shown).map((item) => (
            <li key={item.id}>{renderRow(item)}</li>
          ))}
        </ul>
        {items.length > shown ? (
          <button
            type="button"
            className="bot-info__more"
            onClick={() => setShown((count) => count + MORE_PAGE)}
          >
            {t("synbot:infoShowMore")}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** One row: a leading thumbnail or icon, a one-line title, a quiet trailing line. */
function InfoRow({
  lead,
  title,
  meta,
  hint,
  onOpen,
}: {
  readonly lead: ReactNode;
  readonly title: string;
  readonly meta?: string | null;
  /** The row's tooltip (the full title, a URL or a path). */
  readonly hint?: string;
  readonly onOpen: (() => void) | null;
}) {
  return (
    <button
      type="button"
      className="bot-info__row"
      title={hint ?? title}
      disabled={!onOpen}
      onClick={onOpen ?? undefined}
    >
      <span className="bot-info__lead">{lead}</span>
      <span className="bot-info__title">{title}</span>
      {meta ? <span className="bot-info__meta">{meta}</span> : null}
    </button>
  );
}

function EmptyLine({ children }: { readonly children: ReactNode }) {
  return <p className="bot-info__empty">{children}</p>;
}

// ── Library ──────────────────────────────────────────────────────────

const EMPTY_MESSAGES: readonly never[] = [];

function LibraryView({ bot }: { readonly bot: Bot }) {
  const { t } = useTranslation();
  const messages = useStore(
    useMemo(() => {
      const select = createThreadSelector(bot.threadId);
      return (state: Parameters<typeof select>[0]) => select(state)?.messages ?? EMPTY_MESSAGES;
    }, [bot.threadId]),
  );
  const items = useMemo(() => libraryItems(messages), [messages]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [order, setOrder] = useState<SortOrder>("newest");
  const now = useNowMs(true, TIME_TICK_MS);
  const groups = useMemo(
    () => groupByTime(filterLibrary(items, filter, query), now, order),
    [filter, items, now, order, query],
  );
  const sortLabel = t(order === "newest" ? "synbot:infoSortNewest" : "synbot:infoSortOldest");
  return (
    <div className="bot-info__view">
      <label className="bot-info__search">
        <Icon name="search" size="sm" />
        <TextField
          value={query}
          onChange={setQuery}
          placeholder={t("synbot:infoSearch")}
          aria-label={t("synbot:infoSearch")}
        />
      </label>
      <div className="bot-info__filters">
        <PillGroup
          label={t("synbot:infoKinds")}
          tone="solid"
          values={LIBRARY_FILTERS}
          value={filter}
          onValueChange={setFilter}
          labelOf={(value) => t(FILTER_LABEL[value])}
        />
        <button
          type="button"
          className="hb-icon-btn hb-icon-btn--ghost bot-info__sort"
          aria-label={sortLabel}
          title={sortLabel}
          onClick={() => setOrder((value) => (value === "newest" ? "oldest" : "newest"))}
        >
          <SortIcon className="size-4" aria-hidden />
        </button>
      </div>
      {items.length === 0 ? (
        <EmptyLine>{t("synbot:infoLibraryEmpty")}</EmptyLine>
      ) : groups.length === 0 ? (
        <EmptyLine>{t("synbot:infoNoMatches")}</EmptyLine>
      ) : (
        groups.map((group) => (
          <RowCard
            key={`${group.key}:${filter}:${query}`}
            title={t(GROUP_LABEL[group.key])}
            items={group.items}
            renderRow={(item) => <LibraryRow item={item} />}
          />
        ))
      )}
    </div>
  );
}

function LibraryRow({ item }: { readonly item: LibraryItem }) {
  let lead: ReactNode;
  if (item.kind === "link") {
    lead = <SiteFavicon url={item.target} size={16} />;
  } else if (item.previewUrl) {
    lead = <img className="bot-info__thumb" src={item.previewUrl} alt="" loading="lazy" />;
  } else if (item.kind === "media") {
    lead = <CameraIcon className="size-4" aria-hidden />;
  } else {
    lead = <FileIcon className="size-4" aria-hidden />;
  }
  return (
    <InfoRow
      lead={lead}
      title={item.title}
      hint={item.target}
      onOpen={() =>
        item.kind === "link" ? openExternalLink(item.target) : flashMessageRow(item.messageId)
      }
    />
  );
}

// ── Activity ─────────────────────────────────────────────────────────

function ActivityView({ bot }: { readonly bot: Bot }) {
  const { t } = useTranslation();
  const data = useSynbotStore((store) => store.data);
  const { data: automations } = useAutomations();
  const watches = useMemo(
    () => botWatches(automations.definitions, bot.threadId),
    [automations.definitions, bot.threadId],
  );
  const items = useMemo(
    () =>
      botActivity({
        threadId: bot.threadId,
        tasks: tasksForBot(data, bot.id),
        delegations: data.delegations,
        watches,
        runs: automations.runs,
      }),
    [automations.runs, bot.id, bot.threadId, data, watches],
  );
  const now = useNowMs(true, TIME_TICK_MS);
  const groups = useMemo(() => groupByTime(items, now, "newest"), [items, now]);
  const navigate = useNavigate();
  const openWatch = (automationId: string) =>
    void navigate({ to: "/automations/$automationId", params: { automationId } });

  if (watches.length === 0 && items.length === 0) {
    return <EmptyLine>{t("synbot:infoActivityEmpty")}</EmptyLine>;
  }
  return (
    <div className="bot-info__view">
      {watches.length > 0 ? (
        <RowCard
          title={t("synbotEditor:watches")}
          items={watches}
          renderRow={(watch) => <WatchRow watch={watch} onOpen={() => openWatch(watch.id)} />}
        />
      ) : null}
      {groups.map((group) => (
        <RowCard
          key={group.key}
          title={t(GROUP_LABEL[group.key])}
          items={group.items}
          renderRow={(item) => (
            <ActivityRow item={item} now={now} threadId={bot.threadId} onOpenWatch={openWatch} />
          )}
        />
      ))}
    </div>
  );
}

function WatchRow({
  watch,
  onOpen,
}: {
  readonly watch: AutomationDefinition;
  readonly onOpen: () => void;
}) {
  const { t } = useTranslation();
  return (
    <InfoRow
      lead={<EyeIcon className="size-4" aria-hidden />}
      title={watch.name}
      meta={watch.enabled ? formatCadenceLong(watch.schedule) : t("synbotEditor:watchPaused")}
      onOpen={onOpen}
    />
  );
}

function ActivityRow({
  item,
  now,
  threadId,
  onOpenWatch,
}: {
  readonly item: ActivityItem;
  readonly now: number;
  readonly threadId: ThreadId;
  readonly onOpenWatch: (automationId: string) => void;
}) {
  const { t } = useTranslation();
  const openTask = useOpenTask();
  const openThreadLink = useOpenThreadLink();
  const peer = useSynbotStore((store) =>
    item.kind === "handoff" ? botByThreadId(store.data, item.peerThreadId) : null,
  );
  const when = formatRelativeTimeAgo(item.at, now);
  switch (item.kind) {
    case "task": {
      const worker = item.task.workerThreadId;
      return (
        <InfoRow
          lead={<ListChecksIcon className="size-4" aria-hidden />}
          title={item.title}
          meta={`${t(taskStateKey(item.task.state))} · ${when}`}
          onOpen={worker ? () => openTask(worker) : null}
        />
      );
    }
    case "handoff":
      return (
        <InfoRow
          lead={<BotFace bot={peer} size="card" still />}
          title={item.title}
          hint={t(item.direction === "out" ? "synbot:infoHandoffTo" : "synbot:infoHandoffFrom", {
            name: peer?.name ?? t("synbot:removedBot"),
            brief: item.title,
          })}
          meta={`${t(delegationStateKey(item.delegation.state))} · ${when}`}
          onOpen={item.peerThreadId !== threadId ? () => openThreadLink(item.peerThreadId) : null}
        />
      );
    case "run":
      return (
        <InfoRow
          lead={<RunStatusIndicator status={item.run.status} />}
          title={item.title}
          meta={`${runStatusLabel(item.run.status)} · ${when}`}
          onOpen={() => onOpenWatch(item.run.automationId)}
        />
      );
  }
}
