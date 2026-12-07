// FILE: ProjectImportDestinationMenu.tsx
// Purpose: "Continues with <account>": picks the account an imported copy continues with,
//          among the destinations the server allows for its store. Shared by the import
//          dialog's sources rail and the Import a chat card.
// Layer: Web UI (project import)

import type {
  ProjectImportDestination,
  ProjectImportProvider,
  ProviderInstanceId,
} from "@synara/contracts";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "~/components/ui/menu";
import { useTranslation } from "~/i18n";
import { ChevronDownIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { projectImportAccountName } from "./logic";

export function ProjectImportDestinationMenu(props: {
  readonly provider: ProjectImportProvider;
  /** The account the conversations were found in comes first and is the default. */
  readonly destinations: readonly ProjectImportDestination[];
  readonly value: ProviderInstanceId;
  readonly onValueChange: (providerInstanceId: ProviderInstanceId) => void;
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  const { t } = useTranslation();
  const chosen =
    props.destinations.find((destination) => destination.providerInstanceId === props.value) ??
    props.destinations[0];
  if (!chosen) return null;
  const nameOf = (destination: ProjectImportDestination) =>
    projectImportAccountName({ provider: props.provider, accountLabel: destination.accountLabel });
  return (
    <Menu>
      <MenuTrigger
        disabled={props.disabled}
        render={
          <Button
            variant="link"
            size="xs"
            className={cn(
              "h-auto max-w-full min-w-0 justify-start gap-1 px-0 text-ui-sm font-normal text-muted-foreground hover:text-foreground sm:h-auto sm:text-ui-sm",
              props.className,
            )}
          />
        }
      >
        <span className="min-w-0 truncate">
          {t("workspace:projectImport_continuesWith", {
            // The row above already names the provider; the account name is what
            // tells the choices apart when the line is cut short.
            value0: chosen.accountLabel || nameOf(chosen),
          })}
        </span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
      </MenuTrigger>
      <ComposerPickerMenuPopup align="start" className="min-w-56">
        <MenuGroup>
          <MenuGroupLabel>{t("workspace:projectImport_continueWith")}</MenuGroupLabel>
          <MenuRadioGroup
            value={chosen.providerInstanceId}
            onValueChange={(value) => props.onValueChange(value as ProviderInstanceId)}
          >
            {props.destinations.map((destination) => (
              <MenuRadioItem
                key={destination.providerInstanceId}
                value={destination.providerInstanceId}
                closeOnClick
              >
                <span className="min-w-0 truncate">{nameOf(destination)}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </ComposerPickerMenuPopup>
    </Menu>
  );
}
