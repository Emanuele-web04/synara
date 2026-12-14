// FILE: SkillImportDialog.tsx
// Purpose: Import a local skill folder into the portable or project library.
// Layer: Settings UI components

import { useEffect, useState } from "react";

import type { SkillScope } from "@synara/contracts";

import { ensureNativeApi } from "~/nativeApi";
import { readWorkspaceFrame } from "~/lib/hosts/workspaceFrame";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useTranslation } from "~/i18n";
import { importSkillFolderName } from "~/lib/skillsReactQuery";

export function SkillImportDialog(props: {
  readonly open: boolean;
  readonly scope: SkillScope;
  readonly projectName: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onImport: (input: {
    sourcePath: string;
    folderName: string;
    overwrite: boolean;
  }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [sourcePath, setSourcePath] = useState("");
  const [customName, setCustomName] = useState<string | null>(null);
  const folderName = customName ?? importSkillFolderName(sourcePath);
  const [overwrite, setOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const canBrowse =
    typeof window !== "undefined" &&
    Boolean(window.desktopBridge?.pickFolder) &&
    !readWorkspaceFrame();

  useEffect(() => {
    if (!props.open) return;
    setSourcePath("");
    setCustomName(null);
    setOverwrite(false);
    setError(null);
    setSaving(false);
  }, [props.open]);

  const browse = async () => {
    const picked = await ensureNativeApi()
      .dialogs.pickFolder()
      .catch(() => null);
    if (picked) {
      setSourcePath(picked);
      // Prefill only what the folder-name validator accepts; an unusable basename
      // leaves the field empty so the placeholder asks for a name.
      setCustomName(null);
      setOverwrite(false);
    }
  };

  const submit = async () => {
    const trimmed = sourcePath.trim();
    const targetName = folderName.trim();
    if (trimmed.length === 0) {
      setError(t("settings:skillsManager_importPathRequired"));
      return;
    }
    if (targetName.length === 0) {
      setError(t("settings:skillsManager_importNameRequired"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await props.onImport({ sourcePath: trimmed, folderName: targetName, overwrite });
      props.onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings:skillsManager_importFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!saving) props.onOpenChange(open);
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("settings:skillsManager_importTitle")}</DialogTitle>
          <DialogDescription>{t("settings:skillsManager_importDescription")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-ui-sm text-muted-foreground">
            <span>{t("settings:skillsManager_saveTo")}</span>
            <Badge variant="outline" size="sm">
              {props.scope === "project"
                ? (props.projectName ?? t("settings:skillsManager_scopeProject"))
                : t("settings:skillsManager_scopeComputer")}
            </Badge>
          </div>
          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-ui-sm text-destructive"
            >
              {error}
            </p>
          ) : null}
          <div className="space-y-1.5">
            <label className="text-ui font-medium" htmlFor="skill-import-path">
              {t("settings:skillsManager_importPath")}
            </label>
            <div className="flex gap-2">
              <Input
                id="skill-import-path"
                disabled={saving}
                value={sourcePath}
                onChange={(event) => {
                  const next = event.target.value;
                  setSourcePath(next);
                  setOverwrite(false);
                }}
                placeholder="/Users/you/skills/my-skill"
                autoComplete="off"
                spellCheck={false}
              />
              {canBrowse ? (
                <Button variant="outline" onClick={browse} disabled={saving}>
                  {t("settings:skillsManager_browse")}
                </Button>
              ) : null}
            </div>
            <p className="text-ui-sm text-muted-foreground">
              {t("settings:skillsManager_importHint")}
            </p>
          </div>
          <div className="space-y-1.5">
            <label className="text-ui font-medium" htmlFor="skill-import-name">
              {t("settings:skillsManager_importName")}
            </label>
            <Input
              id="skill-import-name"
              disabled={saving}
              value={folderName}
              onChange={(event) => {
                setCustomName(event.target.value);
                setOverwrite(false);
              }}
              placeholder="my-skill"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-ui-sm text-muted-foreground">
              {t("settings:skillsManager_importNameHint")}
            </p>
          </div>
          <label className="flex items-start gap-2 text-ui">
            <Checkbox
              checked={overwrite}
              onCheckedChange={(checked) => setOverwrite(Boolean(checked))}
              disabled={saving}
            />
            <span>
              <span className="block font-medium">{t("settings:skillsManager_overwrite")}</span>
              <span className="block text-ui-sm text-muted-foreground">
                {t("settings:skillsManager_overwriteHint")}
              </span>
            </span>
          </label>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => props.onOpenChange(false)} disabled={saving}>
            {t("common:form_cancel")}
          </Button>
          <Button onClick={submit} disabled={saving || sourcePath.trim().length === 0}>
            {saving ? t("settings:skillsManager_importing") : t("settings:skillsManager_import")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
