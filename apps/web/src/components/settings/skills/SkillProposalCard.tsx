import { lazy, Suspense, useState } from "react";
import * as Schema from "effect/Schema";
import { ThreadId, type SkillProposal } from "@synara/contracts";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { executionKey } from "~/lib/hosts/executionContext";
import { useStore } from "~/store";
import { useTranslation } from "~/i18n";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";

const Editor = lazy(async () => ({
  default: (await import("./SkillEditorDialog")).SkillEditorDialog,
}));

export function SkillProposalCard(props: {
  id: string;
  threadId: string;
  proposal: SkillProposal;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useLocalStorage(
    executionKey(`skill-proposal-saved:v1:${props.threadId}:${props.id}`),
    "",
    Schema.String,
  );
  const project = useStore((state) => {
    const thread = state.threadShellById?.[ThreadId.makeUnsafe(props.threadId)];
    return state.projects.find((item) => item.id === thread?.projectId);
  });
  const global = project?.kind === "chat";
  const target = global
    ? t("settings:skillsManager_scopeComputer")
    : project?.localName || project?.name;
  return (
    <div className="space-y-2 rounded-xl border p-3 text-ui">
      <div className="font-medium wrap-anywhere">
        {props.proposal.name} · {target}
      </div>
      <p className="wrap-anywhere text-muted-foreground">{props.proposal.description}</p>
      {saved ? (
        <p role="status">{t("settings:skillsManager_savedSkill", { name: saved })}</p>
      ) : (
        <Button
          size="sm"
          disabled={!global && project?.kind !== "project"}
          onClick={() => setOpen(true)}
        >
          {t("settings:skillsManager_reviewSkill")}
        </Button>
      )}
      {open && project && (
        <Suspense fallback={<Skeleton className="h-8" />}>
          <Editor
            key={project.id}
            mode="create"
            open
            entry={null}
            scope={global ? "global" : "project"}
            cwd={global ? null : project.cwd}
            projectName={target ?? null}
            proposal={{ id: props.id, value: props.proposal }}
            onOpenChange={setOpen}
            onCreated={setSaved}
          />
        </Suspense>
      )}
    </div>
  );
}
