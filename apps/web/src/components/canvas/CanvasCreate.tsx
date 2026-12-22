import { useHandleNewChat } from "~/hooks/useHandleNewChat";
import { useTranslation } from "~/i18n";
import { CanvasIcon, GlobeIcon, PlusSignIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { ComposerPickerMenuPopup } from "../chat/ComposerPickerMenuPopup";
import { IconButton } from "../ui/icon-button";
import { Menu, MenuItem, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { askInChat } from "./canvasPane";

const CREATIONS = [
  {
    label: "workspace:canvasItemDesign",
    kind: "design",
    Icon: CanvasIcon,
    tone: "bg-violet-200 text-violet-700 dark:bg-violet-900 dark:text-violet-200",
  },
  {
    label: "workspace:canvasItemArtifact",
    kind: "artifact",
    Icon: GlobeIcon,
    tone: "bg-blue-200 text-blue-700 dark:bg-blue-900 dark:text-blue-200",
  },
] as const;

interface CanvasCreateProps {
  disabled: boolean;
  onDesign: () => void;
}

function useNewArtifact() {
  const { t } = useTranslation();
  const { handleNewChat } = useHandleNewChat();
  return async () => {
    const result = await handleNewChat({ fresh: true });
    if (result.ok && result.threadId)
      return askInChat(result.threadId, t("workspace:canvasCreateArtifactPrompt"));
    toastManager.add({
      type: "error",
      title: t("chat:unableToPrepareANewChat"),
      description: result.ok ? undefined : result.error,
    });
  };
}

export function CanvasCreateTiles({ disabled, onDesign }: CanvasCreateProps) {
  const { t } = useTranslation();
  const newArtifact = useNewArtifact();
  return (
    <section aria-label={t("workspace:canvasCreateTitle")} className="space-y-3">
      <h2 className="text-ui-sm text-muted-foreground">{t("workspace:canvasCreateTitle")}</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2.5">
        {CREATIONS.map((creation) => (
          <button
            key={creation.label}
            type="button"
            disabled={disabled}
            className="group/create rounded-xl text-start outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            onClick={() => (creation.kind === "design" ? onDesign() : void newArtifact())}
          >
            <span
              className={cn(
                "relative grid aspect-[10/7] place-items-center overflow-hidden rounded-xl",
                creation.tone,
              )}
            >
              <creation.Icon
                aria-hidden="true"
                className="absolute -end-5 -bottom-6 size-24 rotate-12 opacity-[0.12]"
              />
              <creation.Icon
                aria-hidden="true"
                className="relative size-8 transition-transform duration-200 ease-out group-hover/create:scale-110 motion-reduce:transition-none"
              />
            </span>
            <span className="mt-2 block truncate px-0.5 text-ui">{t(creation.label)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function CanvasCreateMenu({ disabled, onDesign }: CanvasCreateProps) {
  const { t } = useTranslation();
  const newArtifact = useNewArtifact();
  const label = t("workspace:canvasCreateTitle");
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton size="icon-sm" label={label} tooltip={label} disabled={disabled}>
            <PlusSignIcon className="size-4" />
          </IconButton>
        }
      />
      <ComposerPickerMenuPopup align="end" side="bottom">
        {CREATIONS.map((creation) => (
          <MenuItem
            key={creation.label}
            onClick={() => (creation.kind === "design" ? onDesign() : void newArtifact())}
          >
            <creation.Icon className="size-3.5 shrink-0 opacity-70" />
            {t(creation.label)}
          </MenuItem>
        ))}
      </ComposerPickerMenuPopup>
    </Menu>
  );
}

export function NewArtifactButton({ disabled }: Pick<CanvasCreateProps, "disabled">) {
  const { t } = useTranslation();
  const newArtifact = useNewArtifact();
  const label = t("workspace:canvasNewArtifact");
  return (
    <IconButton
      size="icon-sm"
      label={label}
      tooltip={label}
      disabled={disabled}
      onClick={() => void newArtifact()}
    >
      <PlusSignIcon className="size-4" />
    </IconButton>
  );
}
