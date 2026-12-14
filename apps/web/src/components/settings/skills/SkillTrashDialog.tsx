import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SkillTrashItem } from "@synara/contracts";
import {
  Dialog,
  DialogPopup,
  DialogPanel,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { useTranslation } from "~/i18n";
import { ensureNativeApi } from "~/nativeApi";
import {
  restoreSkill,
  skillMutationErrorMessage,
  skillsQueryKeys,
  skillTargetFor,
} from "~/lib/skillsReactQuery";
import { SettingsCard, SettingsListRow } from "../SettingsPanelPrimitives";

export function SkillTrashDialog({
  cwd,
  scopeLabel,
  onClose,
}: {
  cwd: string | null;
  scopeLabel: string;
  onClose: () => void;
}) {
  const { t, formatLocale } = useTranslation();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: skillsQueryKeys.trash(cwd),
    queryFn: () => ensureNativeApi().skills.listTrash(cwd ? { cwd } : {}),
    retry: false,
    refetchOnMount: "always",
  });
  const restore = useMutation({
    mutationFn: (item: SkillTrashItem) =>
      restoreSkill(client, {
        target: skillTargetFor(cwd ? "project" : "global", cwd, item.relativePath),
        item,
      }),
    onSuccess: async () => {
      await query.refetch();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !restore.isPending) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t("settings:skillsManager_trash")} · {scopeLabel}
          </DialogTitle>
          <DialogDescription>{t("settings:skillsManager_restoreHint")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          {restore.isError && (
            <p role="alert" className="text-ui-sm text-destructive">
              {skillMutationErrorMessage(restore.error)}
            </p>
          )}
          {restore.isSuccess && (
            <p role="status">
              {t("settings:skillsManager_restored", { name: restore.variables.relativePath })}
            </p>
          )}
          {query.isLoading ? (
            <Skeleton className="h-24" />
          ) : query.isError ? (
            <div role="alert">
              {skillMutationErrorMessage(query.error)}{" "}
              <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                {t("settings:skillsManager_retry")}
              </Button>
            </div>
          ) : (
            query.data && (
              <>
                {query.data.unavailable > 0 && (
                  <p className="text-ui-sm text-muted-foreground">
                    {t("settings:skillsManager_unavailable", { total: query.data.unavailable })}
                  </p>
                )}
                {query.data.items.length === 0 ? (
                  <p>{t("settings:skillsManager_trashEmpty")}</p>
                ) : (
                  <SettingsCard>
                    {query.data.items.map((item) => (
                      <SettingsListRow
                        key={item.id}
                        title={item.relativePath}
                        description={
                          <time dateTime={item.deletedAt}>
                            {new Date(item.deletedAt).toLocaleString(formatLocale)}
                          </time>
                        }
                        actions={
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={t("settings:skillsManager_restoreName", {
                              name: item.relativePath,
                            })}
                            disabled={restore.isPending || query.isFetching}
                            onClick={() => restore.mutate(item)}
                          >
                            {t("settings:skillsManager_restore")}
                          </Button>
                        }
                      />
                    ))}
                  </SettingsCard>
                )}
              </>
            )
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
