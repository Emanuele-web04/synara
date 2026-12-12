// FILE: InlineVisual.tsx
// Purpose: One agent-published inline visual, drawn the way it was published: a component
//          spec with the app's own components, or an HTML document in a sandboxed frame.
// Layer: Chat transcript row content
// Exports: InlineVisual

import type { InlineVisualActivityPayload, ThreadId } from "@synara/contracts";

import { useTranslation } from "~/i18n";
import { GlobeIcon } from "~/lib/icons";
import { openArtifactPane } from "../artifacts/artifactPane";
import { Button } from "../ui/button";
import { InlineVisualBlocks, type InlineVisualBlocksActions } from "./InlineVisualBlocks";
import { InlineVisualFrame } from "./InlineVisualFrame";

export function InlineVisual({
  threadId,
  visual,
  actions,
  onScrollIntent,
}: {
  readonly threadId: ThreadId;
  readonly visual: InlineVisualActivityPayload;
  readonly actions: InlineVisualBlocksActions;
  readonly onScrollIntent?: ((upward: boolean) => void) | undefined;
}) {
  const { t } = useTranslation();
  if (visual.format === "artifact") {
    const { artifactId, title } = visual;
    if (!artifactId) return null;
    return (
      <Button
        variant="outline"
        className="flex h-auto w-full max-w-md justify-start gap-3 rounded-xl px-3 py-3"
        onClick={() => openArtifactPane(threadId, artifactId)}
      >
        <GlobeIcon className="size-5 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-col items-start">
          <span className="max-w-full truncate text-ui font-medium">{title}</span>
          <span className="text-ui-xs text-muted-foreground">{t("workspace:artifactTitle")}</span>
        </span>
        <span className="text-ui-sm">{t("workspace:artifactOpen")}</span>
      </Button>
    );
  }
  return visual.format === "components" ? (
    <InlineVisualBlocks threadId={threadId} visual={visual} actions={actions} />
  ) : (
    <InlineVisualFrame threadId={threadId} visual={visual} onScrollIntent={onScrollIntent} />
  );
}
