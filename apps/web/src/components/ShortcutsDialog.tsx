// FILE: ShortcutsDialog.tsx
// Purpose: Render a context-aware keyboard shortcuts reference as a slim, app-style dialog with search.
// Layer: Chat shell overlay
// Depends on: shared dialog UI, shortcut label builder, and current project script metadata.

import type { ResolvedKeybindingsConfig } from "@synara/contracts";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { ShortcutKbd } from "./ui/kbd";
import {
  buildShortcutSheetSections,
  filterShortcutSheetSections,
  type ShortcutSheetContext,
  type ShortcutSheetSection,
} from "../shortcutsSheet";
import { useDesignCanvasAccess } from "./canvas/designCanvasAccess";
import type { ProjectScript } from "../types";
import { useSpacesEnabled } from "~/hooks/useSpacesEnabled";
import { useTranslation } from "~/i18n";

export default function ShortcutsDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  keybindings: ResolvedKeybindingsConfig;
  projectScripts: ReadonlyArray<ProjectScript>;
  platform: string;
  context: ShortcutSheetContext;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-xl">
        {/* Query state lives below DialogPopup, which unmounts its children on
            close — every open starts with an empty search and fresh focus,
            with no reset effect. */}
        <ShortcutsDialogContent
          keybindings={props.keybindings}
          projectScripts={props.projectScripts}
          platform={props.platform}
          context={props.context}
        />
      </DialogPopup>
    </Dialog>
  );
}

function ShortcutsDialogContent(props: {
  keybindings: ResolvedKeybindingsConfig;
  projectScripts: ReadonlyArray<ProjectScript>;
  platform: string;
  context: ShortcutSheetContext;
}) {
  const { t } = useTranslation();

  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  // Autofocus the search input so the user can type immediately after Mod+/.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, []);

  // The canvas's own keys are listed only where this host serves the canvas (Synara Pro).
  const canvas = useDesignCanvasAccess() === "granted";
  const spacesEnabled = useSpacesEnabled();
  const sections = buildShortcutSheetSections({
    keybindings: spacesEnabled
      ? props.keybindings
      : props.keybindings.filter(({ command }) => !command.startsWith("space.")),
    projectScripts: props.projectScripts,
    platform: props.platform,
    context: props.context,
    canvas,
  });
  const filteredSections = filterShortcutSheetSections(sections, query);
  const hasResults = filteredSections.some((section) => section.entries.length > 0);

  return (
    <>
      <DialogHeader className="pb-2">
        <DialogTitle className="text-base">{t("common:advanced_keybindings")}</DialogTitle>
        <DialogDescription className="text-ui leading-snug">
          {t("common:reflectsTheBindingsActiveInYourCurrentContext")}
        </DialogDescription>
        <div className="pt-2">
          <Input
            ref={inputRef}
            type="search"
            size="sm"
            placeholder={t("common:shortcuts_searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query.length > 0) {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }}
            className="rounded-md"
            nativeInput
            aria-label={t("common:searchShortcuts")}
          />
        </div>
      </DialogHeader>

      <DialogPanel className="max-h-[min(70vh,560px)] px-0 py-0">
        {hasResults ? (
          <div className="flex flex-col">
            {filteredSections.map((section, index) => (
              <ShortcutSection key={section.id} section={section} isFirst={index === 0} />
            ))}
          </div>
        ) : (
          <div className="px-6 py-10 text-center text-ui leading-snug text-muted-foreground">
            {t("common:noShortcutsMatch")}
            {query}&rdquo;.
          </div>
        )}
      </DialogPanel>
    </>
  );
}

function ShortcutSection({
  section,
  isFirst,
}: {
  section: ShortcutSheetSection;
  isFirst: boolean;
}) {
  if (section.entries.length === 0) return null;
  const muted = section.tone === "muted";
  return (
    <section className={cn(!isFirst && "border-t border-[color:var(--color-border-light)]")}>
      <header className="flex items-baseline justify-between gap-3 px-6 pt-4 pb-2">
        <h3
          className={cn(
            "text-ui-sm font-semibold",
            muted ? "text-[var(--color-text-foreground-tertiary)]" : "text-muted-foreground",
          )}
        >
          {section.title}
        </h3>
        <p className="truncate text-ui-sm text-[var(--color-text-foreground-tertiary)]">
          {section.description}
        </p>
      </header>
      <ul className={cn("px-3 pb-3", muted && "opacity-75")}>
        {section.entries.map((entry) => (
          <li
            key={entry.id}
            className="group flex items-center justify-between gap-4 rounded-md px-3 py-1.5 hover:bg-muted/60"
          >
            <span className="min-w-0 truncate text-ui leading-snug text-foreground">
              {entry.label}
            </span>
            <ShortcutKbd shortcutLabel={entry.shortcutLabel} groupClassName="shrink-0" />
          </li>
        ))}
      </ul>
    </section>
  );
}
