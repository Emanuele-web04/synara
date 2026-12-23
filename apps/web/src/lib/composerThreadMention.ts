import type { ThreadId } from "@synara/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import { resolveThreadMentionForThreadId } from "../hooks/useComposerCommandMenuItems";
import { useStore } from "../store";
import { createComposerThreadMentionSourcesSelector } from "../storeSelectors";
import { appendComposerPromptText } from "./chatReferences";
import { formatComposerMentionToken } from "./composerMentions";

/** False when the thread is unavailable or cannot be mentioned from this one. */
export function appendThreadMentionToComposer(
  threadId: ThreadId,
  mentionedThreadId: string,
  promptFor: (mentionToken: string) => string = (mentionToken) => mentionToken,
): boolean {
  const state = useStore.getState();
  const mention = resolveThreadMentionForThreadId({
    threads: createComposerThreadMentionSourcesSelector()(state),
    projects: state.projects,
    currentThreadId: threadId,
    threadId: mentionedThreadId,
  });
  if (!mention) return false;
  appendComposerPromptText(threadId, promptFor(formatComposerMentionToken(mention.name)));
  const { draftsByThreadId, setMentions } = useComposerDraftStore.getState();
  setMentions(threadId, [
    ...(draftsByThreadId[threadId]?.mentions ?? []).filter(({ name }) => name !== mention.name),
    mention,
  ]);
  return true;
}
