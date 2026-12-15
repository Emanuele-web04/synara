// FILE: inboxUpdate.logic.ts
// Purpose: Pure rules for agents' Inbox updates: which of a thread's `inbox.update` activities
//          is its card, and the Markdown that draws its summary and attachments with the
//          chat's own renderer (local images and videos inline, files and links as links).
// Layer: Web inbox logic
// Exports: latestInboxUpdate, inboxUpdateMarkdown, InboxUpdateEntry

import {
  INBOX_UPDATE_ACTIVITY_KIND,
  InboxUpdate,
  type InboxUpdateAttachment,
} from "@synara/contracts";
import {
  isSupportedLocalImagePath,
  isSupportedLocalVideoPath,
} from "@synara/shared/localPreviewFiles";
import { Option, Schema } from "effect";

const decodeUpdate = Schema.decodeUnknownOption(InboxUpdate);

export interface InboxUpdateEntry {
  readonly update: InboxUpdate;
  /** The activity's id: keeps each update's interactive state apart. */
  readonly id: string;
  readonly createdAt: string;
}

/**
 * The thread's newest update that decodes. None once the user has written after it: they have
 * answered it, and what the agent does next is not that card any more.
 */
export function latestInboxUpdate(
  activities: readonly {
    readonly id: string;
    readonly kind: string;
    readonly payload: unknown;
    readonly createdAt: string;
  }[],
  latestUserMessageAt: string | null | undefined,
): InboxUpdateEntry | null {
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index];
    if (activity?.kind !== INBOX_UPDATE_ACTIVITY_KIND) continue;
    const update = Option.getOrNull(decodeUpdate(activity.payload));
    if (!update) continue;
    if (latestUserMessageAt && Date.parse(activity.createdAt) < Date.parse(latestUserMessageAt)) {
      return null;
    }
    return { update, id: activity.id, createdAt: activity.createdAt };
  }
  return null;
}

// A label inside Markdown link text: no brackets, backslashes or line breaks to break out.
const linkText = (text: string) =>
  text
    .replace(/[[\]\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();

function isWebUrl(source: string): boolean {
  return /^https?:\/\//i.test(source);
}

function attachmentMarkdown({ source, label, caption }: InboxUpdateAttachment): string {
  const name = linkText(label ?? source.split(/[\\/]/).pop() ?? source);
  const note = caption ? `\n\n${linkText(caption)}` : "";
  // Local images and videos go through the chat's preview route, as in an agent's reply.
  if (
    !isWebUrl(source) &&
    (isSupportedLocalImagePath(source) || isSupportedLocalVideoPath(source))
  ) {
    return `![${name}](<${source}>)${note}`;
  }
  const href = isWebUrl(source) ? source : `file://${encodeURI(source)}`;
  return `[${name}](<${href}>)${note}`;
}

/** The update's summary, then its attachments, as Markdown for the chat's renderer. */
export function inboxUpdateMarkdown(update: InboxUpdate): string {
  return [update.summary, ...(update.attachments ?? []).map(attachmentMarkdown)]
    .filter((part): part is string => !!part)
    .join("\n\n");
}
