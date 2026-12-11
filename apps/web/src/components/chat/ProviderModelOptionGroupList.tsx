// FILE: ProviderModelOptionGroupList.tsx
// Purpose: Renders grouped provider model radio items with optional collapsible sections.
// Layer: Chat composer presentation
// Depends on: menu radio primitives, collapsible UI, and provider model grouping helpers.

import { useState } from "react";

import { cn } from "~/lib/utils";
import {
  resolveModelGroupDefaultOpen,
  shouldUseCollapsibleModelGroups,
  providerModelCostMultiplierLabel,
  providerModelOptionProvenanceLabel,
  type ProviderModelOption,
  type ProviderModelOptionGroup,
} from "../../providerModelOptions";
import type { ProviderInstanceId, ProviderKind } from "@synara/contracts";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { MenuGroup, MenuGroupLabel, MenuRadioItem } from "../ui/menu";
import {
  COMPOSER_PICKER_MODEL_GROUP_HEADER_CLASS_NAME,
  COMPOSER_PICKER_MODEL_ROW_LABEL_INDENT_CLASS_NAME,
} from "./composerPickerStyles";
import { ModelStarButton } from "./ModelStarButton";
import { useTranslation } from "~/i18n";

type FavoriteModelProvider = "cursor" | "opencode" | "pi";

type ProviderModelOptionGroupListProps = {
  groupedOptions: ReadonlyArray<ProviderModelOptionGroup>;
  provider: ProviderKind;
  activeModel: string;
  isSearching: boolean;
  instanceId: ProviderInstanceId;
  favoriteProvider: FavoriteModelProvider | null;
  favoriteModelSlugSet: ReadonlySet<string> | undefined;
  onToggleFavorite: (
    provider: FavoriteModelProvider,
    instanceId: ProviderInstanceId,
    slug: string,
  ) => void;
  onAfterSelection?: () => void;
};

function ProviderModelRadioItem(
  props: Readonly<{
    provider: ProviderKind;
    modelOption: ProviderModelOption;
    instanceId: ProviderInstanceId;
    favoriteProvider: FavoriteModelProvider | null;
    isFavorite: boolean;
    showProvenance: boolean;
    onToggleFavorite: (
      provider: FavoriteModelProvider,
      instanceId: ProviderInstanceId,
      slug: string,
    ) => void;
    onAfterSelection?: () => void;
  }>,
) {
  const { t } = useTranslation();

  const {
    provider,
    modelOption,
    instanceId,
    favoriteProvider,
    isFavorite,
    showProvenance,
    onToggleFavorite,
    onAfterSelection,
  } = props;
  const supportsFavorites = favoriteProvider !== null;
  const costMultiplierLabel =
    provider === "droid" ? providerModelCostMultiplierLabel(modelOption.description) : null;
  const preserveChildLayout = supportsFavorites || costMultiplierLabel !== null;
  const provenanceLabel = showProvenance
    ? providerModelOptionProvenanceLabel({ provider, option: modelOption })
    : null;
  const accessibleModelName = provenanceLabel
    ? `${modelOption.name} — ${provenanceLabel}`
    : modelOption.name;

  return (
    <MenuRadioItem
      key={`${provider}:${modelOption.slug}`}
      value={modelOption.slug}
      {...(provenanceLabel ? { "aria-label": accessibleModelName } : {})}
      preserveChildLayout={preserveChildLayout}
      className={costMultiplierLabel ? "grid-cols-[minmax(0,1fr)_auto]" : undefined}
      trailing={
        supportsFavorites ? (
          <ModelStarButton
            starred={isFavorite}
            label={
              isFavorite
                ? t("chat:removeFromFavourites", { value0: accessibleModelName })
                : t("chat:addToFavourites", { value0: accessibleModelName })
            }
            onToggle={() => onToggleFavorite(favoriteProvider, instanceId, modelOption.slug)}
          />
        ) : costMultiplierLabel && modelOption.description ? (
          <span
            title={modelOption.description}
            className="shrink-0 text-ui-xs font-medium tabular-nums text-[var(--color-text-foreground-tertiary)]"
          >
            <span aria-hidden="true">{costMultiplierLabel}</span>
            <span className="sr-only">{modelOption.description}</span>
          </span>
        ) : null
      }
      onClick={() => {
        onAfterSelection?.();
      }}
    >
      {preserveChildLayout ? (
        <span
          className={cn(
            "flex min-w-0 flex-col",
            supportsFavorites && COMPOSER_PICKER_MODEL_ROW_LABEL_INDENT_CLASS_NAME,
          )}
        >
          <span className="block min-w-0 truncate">{modelOption.name}</span>
          {provenanceLabel ? (
            <span
              aria-hidden="true"
              className="block min-w-0 truncate text-ui-xs leading-tight text-[var(--color-text-foreground-tertiary)]"
            >
              {provenanceLabel}
            </span>
          ) : null}
        </span>
      ) : (
        modelOption.name
      )}
    </MenuRadioItem>
  );
}

function CollapsibleModelGroup(
  props: Readonly<{
    group: ProviderModelOptionGroup;
    defaultOpen: boolean;
    children: React.ReactNode;
  }>,
) {
  const [open, setOpen] = useState(props.defaultOpen);

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="px-0.5">
      <CollapsibleTrigger
        className={cn(
          COMPOSER_PICKER_MODEL_GROUP_HEADER_CLASS_NAME,
          open && "text-muted-foreground",
        )}
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
      >
        <DisclosureChevron open={open} className="col-start-1 size-3 shrink-0 opacity-50" />
        <span className="col-start-2 min-w-0 truncate normal-case tracking-normal">
          {props.group.label}
        </span>
        <span className="col-start-3 shrink-0 justify-self-end rounded-full bg-[color-mix(in_srgb,var(--foreground)_6%,transparent)] px-1.5 py-px text-ui-2xs font-normal tabular-nums normal-case tracking-normal text-[var(--color-text-foreground-tertiary)]">
          {props.group.options.length}
        </span>
      </CollapsibleTrigger>
      <CollapsiblePanel className="flex flex-col gap-px pb-0.5">{props.children}</CollapsiblePanel>
    </Collapsible>
  );
}

export function ProviderModelOptionGroupList(props: ProviderModelOptionGroupListProps) {
  const useCollapsibleGroups = shouldUseCollapsibleModelGroups(
    props.groupedOptions.length,
    props.isSearching,
  );

  return (
    <div className="flex flex-col gap-px">
      {props.groupedOptions.map((group) => {
        const groupItems = group.options.map((modelOption) => (
          <ProviderModelRadioItem
            key={`${props.provider}:${modelOption.slug}`}
            provider={props.provider}
            modelOption={modelOption}
            instanceId={props.instanceId}
            favoriteProvider={props.favoriteProvider}
            isFavorite={props.favoriteModelSlugSet?.has(modelOption.slug) ?? false}
            showProvenance={group.key === "__favorites__"}
            onToggleFavorite={props.onToggleFavorite}
            {...(props.onAfterSelection ? { onAfterSelection: props.onAfterSelection } : {})}
          />
        ));

        if (group.label === null) {
          return (
            <MenuGroup
              key={`${props.provider}:${group.key}`}
              className="flex flex-col gap-px px-0.5"
            >
              {groupItems}
            </MenuGroup>
          );
        }

        if (useCollapsibleGroups) {
          return (
            <CollapsibleModelGroup
              key={`${props.provider}:${group.key}`}
              group={group}
              defaultOpen={resolveModelGroupDefaultOpen({
                groupKey: group.key,
                options: group.options,
                activeModel: props.activeModel,
                groupCount: props.groupedOptions.length,
              })}
            >
              {groupItems}
            </CollapsibleModelGroup>
          );
        }

        return (
          <MenuGroup key={`${props.provider}:${group.key}`} className="flex flex-col gap-px px-0.5">
            <MenuGroupLabel>{group.label}</MenuGroupLabel>
            {groupItems}
          </MenuGroup>
        );
      })}
    </div>
  );
}
