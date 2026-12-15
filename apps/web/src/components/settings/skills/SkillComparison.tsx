// Render the same split diff engine as the workspace, loaded only on demand.
import { MultiFileDiff } from "@pierre/diffs/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { skillContentQueryOptions } from "~/lib/skillsReactQuery";
import { SelectItem } from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { useTranslation } from "~/i18n";
import type { SkillManagerEntry } from "../skillsSettingsModel";
import { SettingsSelectControl } from "../SettingControls";

export default function SkillComparison({
  entry,
  cwd,
  contents,
}: {
  entry: SkillManagerEntry;
  cwd: string | null;
  contents: string;
}) {
  const { t } = useTranslation();
  const choices = entry.copies.filter(
    (copy) => copy.readable !== false && copy.id !== entry.primaryCopy?.id,
  );
  const [id, setId] = useState("");
  const left = choices.find((copy) => copy.id === id) ?? choices[0];
  const right = entry.primaryCopy;
  const query = useQuery(
    skillContentQueryOptions({
      path: left?.path ?? null,
      cwd,
      instanceId: left?.providerInstanceId,
    }),
  );
  if (!left || !right) return null;
  return (
    <div className="space-y-3">
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <SettingsSelectControl
            value={left.id}
            onValueChange={setId}
            ariaLabel={t("settings:skillsManager_compareWith")}
            valueContent={left.originLabel}
            triggerClassName="w-full"
          >
            {choices.map((copy) => (
              <SelectItem key={copy.id} value={copy.id}>
                <span className="break-all">
                  {copy.originLabel} · {copy.directory}
                </span>
              </SelectItem>
            ))}
          </SettingsSelectControl>
          <p className="break-all text-ui-sm text-muted-foreground">{left.path}</p>
        </div>
        <div className="min-w-0 space-y-1">
          <p className="font-medium text-ui">{right.originLabel}</p>
          <p className="break-all text-ui-sm text-muted-foreground">{right.path}</p>
        </div>
      </div>
      {query.isLoading ? (
        <Skeleton className="h-48" />
      ) : !query.data ? (
        <p role="alert">{t("settings:skillsManager_detailLoadFailed")}</p>
      ) : query.data.contents === contents ? (
        <p role="status">{t("settings:skillsManager_identical")}</p>
      ) : (
        <div className="max-h-[52vh] overflow-auto rounded-xl border border-border">
          <MultiFileDiff
            oldFile={{ name: "SKILL.md", contents: query.data.contents }}
            newFile={{ name: "SKILL.md", contents }}
            options={{ diffStyle: "split", disableFileHeader: true, overflow: "wrap" }}
          />
        </div>
      )}
    </div>
  );
}
