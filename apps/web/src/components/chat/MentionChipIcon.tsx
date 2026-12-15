import { renderStaticMarkup } from "~/lib/renderStaticMarkup";
import { getFileIconName, inferEntryKindFromPath } from "~/file-icons";
import {
  findThreadProviderMentionReferenceForToken,
  resolveMentionChipKind,
  threadIdFromProviderMentionReference,
  type MentionChipKind,
} from "~/lib/composerMentions";
import { CentralIcon, createCentralIconElement } from "~/lib/central-icons";
import {
  AGENT_ROBOT_ICON_NAME,
  BotIcon,
  MessageCircleIcon,
  PluginIcon,
  FolderIcon,
} from "~/lib/icons";
import { COMPOSER_INLINE_MENTION_CHIP_ICON_CLASS_NAME } from "../composerInlineChip";
import type { ProviderMentionReference } from "@synara/contracts";
import { threadIdFromThreadMentionPath } from "@synara/shared/threadMentions";
import { useStore } from "~/store";
import { resolveThreadDisplayProvider } from "~/lib/threadDisplayProvider";
import { ProviderIcon } from "../ProviderIcon";
import { ConnectorIcon } from "../ConnectorIcon";

export type { MentionChipKind };

function composerMentionChipCentralIconName(
  path: string,
  kind: MentionChipKind = "path",
): string | null {
  if (kind === "mate") return AGENT_ROBOT_ICON_NAME;
  if (kind === "plugin" || path.startsWith("plugin://")) {
    return "puzzle";
  }
  if (inferEntryKindFromPath(path) === "directory") {
    return null;
  }
  return getFileIconName(path);
}

export const MentionChipIcon = function MentionChipIcon(props: {
  path: string;
  theme: "light" | "dark";
  kind?: MentionChipKind;
  mentionReferences?: ReadonlyArray<ProviderMentionReference>;
  className?: string;
}) {
  const className = props.className ?? COMPOSER_INLINE_MENTION_CHIP_ICON_CLASS_NAME;
  const resolvedKind = resolveMentionChipKind(props.path, {
    ...(props.kind ? { kind: props.kind } : {}),
    ...(props.mentionReferences ? { mentionReferences: props.mentionReferences } : {}),
  });
  const threadMention = findThreadProviderMentionReferenceForToken(
    props.path,
    props.mentionReferences,
  );
  const threadId = threadMention
    ? threadIdFromProviderMentionReference(threadMention)
    : threadIdFromThreadMentionPath(props.path);
  const threadProvider = useStore((state) => {
    if (!threadId) return null;
    const thread = state.sidebarThreadSummaryById[threadId];
    return thread ? resolveThreadDisplayProvider(thread) : null;
  });
  if (resolvedKind === "mate") {
    return <BotIcon className={className} />;
  }
  if (resolvedKind === "thread") {
    return (
      <ProviderIcon
        provider={threadProvider}
        className={className}
        fallback={<MessageCircleIcon className={className} />}
      />
    );
  }
  if (resolvedKind === "plugin") {
    return <PluginIcon className={className} />;
  }
  if (resolvedKind === "connector") {
    return <ConnectorIcon name={props.path} className={className} />;
  }
  const kind = inferEntryKindFromPath(props.path);
  if (kind === "directory") {
    return <FolderIcon className={className} />;
  }
  return <CentralIcon name={getFileIconName(props.path)} className={className} />;
};

export function createMentionChipIconElement(
  path: string,
  kind: MentionChipKind = "path",
  className: string = COMPOSER_INLINE_MENTION_CHIP_ICON_CLASS_NAME,
): HTMLElement {
  const iconName = composerMentionChipCentralIconName(path, kind);
  if (iconName === null) {
    const host = document.createElement("span");
    host.ariaHidden = "true";
    host.innerHTML = renderStaticMarkup(<FolderIcon aria-hidden="true" className={className} />);
    return host;
  }
  return (
    createCentralIconElement(iconName, className) ??
    createCentralIconElement("code-brackets", className) ??
    document.createElement("span")
  );
}
