import { providerAccountNeedsSignIn } from "~/lib/providerSetupStatus";
import {
  type ProviderInstanceId,
  type ProviderKind,
  type ServerProviderStatus,
} from "@synara/contracts";
import { type CSSProperties, type ReactNode } from "react";

import { PlusIcon, StarFilledIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  normalizeProviderAccentColor,
  providerAccountIdentityLabel,
  providerAccountQualifiedLabel,
} from "~/lib/providerInstancePresentation";
import { ProviderAccountDot, ProviderAccountIcon } from "../ProviderAccountMark";
import { SurfaceTabStrip } from "./chatHeaderControls";
import { type ComposerModelPickerTab, STARRED_TAB } from "./ComposerModelPicker.logic";
import {
  findProviderStatusForInstance,
  type ProviderModelPickerInstance,
  resolveLiveProviderAvailability,
} from "./ProviderModelPicker";
import { useTranslation } from "~/i18n";

function PickerTabButton(props: {
  label: string;
  tab?: boolean;
  tooltip?: string;
  active: boolean;
  disabled?: boolean;
  accentColor?: string | undefined;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            role={props.tab === false ? undefined : "tab"}
            aria-label={props.label}
            aria-selected={props.tab === false ? undefined : props.active}
            {...(props.active ? { "data-surface-tab-active": "" } : {})}
            // Not the native `disabled`: a disabled button swallows the hover that shows why the tab is closed.
            aria-disabled={props.disabled ?? false}
            className={cn(
              "relative flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1.5 text-[var(--color-text-foreground-tertiary)] outline-none transition-colors hover:bg-[var(--color-background-button-secondary-hover)] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/60 aria-disabled:cursor-default aria-disabled:hover:bg-transparent aria-disabled:hover:text-[var(--color-text-foreground-tertiary)]",
              props.active &&
                "text-foreground after:absolute after:inset-x-1.5 after:-bottom-1 after:h-0.5 after:rounded-full after:bg-[var(--tab-accent,var(--color-text-accent,currentColor))]",
            )}
            style={
              props.accentColor
                ? ({ "--tab-accent": props.accentColor } as CSSProperties)
                : undefined
            }
            onClick={() => {
              if (!props.disabled) props.onSelect();
            }}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="top" variant="picker">
        {props.tooltip ?? props.label}
      </TooltipPopup>
    </Tooltip>
  );
}

export type ComposerModelPickerProviderTab = {
  provider: ProviderKind;
  instanceId: ProviderInstanceId;
  label: string;
  name: string | null;
  dotted: boolean;
  accentColor?: string | undefined;
  iconDataUrl?: string | undefined;
  hideAccountName: boolean;
  identity: string | null;
  unavailableLabel: string | null;
  blocked: boolean;
  setupMessage: string | null;
  needsSignIn: boolean;
};

function describeUnavailableAccount(label: string, status: ServerProviderStatus): string {
  const reason =
    status.status === "error" || !status.available
      ? "Unavailable"
      : status.status === "warning"
        ? "Limited"
        : "Not ready";
  return [`${label} — ${reason}.`, status.message?.trim()].filter(Boolean).join(" ");
}

function resolveAccountTabState(input: {
  label: string;
  status: ServerProviderStatus | undefined;
  lockedToSibling: boolean;
}): Pick<
  ComposerModelPickerProviderTab,
  "unavailableLabel" | "blocked" | "setupMessage" | "needsSignIn"
> {
  const { label, status } = input;
  if (input.lockedToSibling) {
    return {
      unavailableLabel: `${label} is unavailable in this thread. Start a new thread to switch accounts.`,
      blocked: true,
      setupMessage: null,
      needsSignIn: false,
    };
  }
  if (!resolveLiveProviderAvailability(status).disabled) {
    return { unavailableLabel: null, blocked: false, setupMessage: null, needsSignIn: false };
  }
  if (!status) {
    return {
      unavailableLabel: `${label} — Checking.`,
      blocked: true,
      setupMessage: null,
      needsSignIn: false,
    };
  }
  const needsSignIn = providerAccountNeedsSignIn({ status, enabled: status.enabled !== false });
  return {
    unavailableLabel: describeUnavailableAccount(label, status),
    blocked: false,
    setupMessage: needsSignIn
      ? "Sign in here and Synara opens the login for you, no terminal needed."
      : status.authStatus === "unauthenticated"
        ? "Open provider setup to sign in to this account."
        : (status.message?.trim() ?? `${label} is unavailable right now.`),
    needsSignIn,
  };
}

export function resolveComposerModelPickerProviderTabs(input: {
  options: ReadonlyArray<{ value: ProviderKind; label: string }>;
  providers: ReadonlyArray<ServerProviderStatus> | undefined;
  providerInstances?: ReadonlyArray<ProviderModelPickerInstance> | undefined;
  lockedInstanceId?: ProviderInstanceId | null | undefined;
}): ComposerModelPickerProviderTab[] {
  return input.options.flatMap((option) => {
    const accounts = (input.providerInstances ?? []).filter(
      (instance) => instance.enabled && instance.provider === option.value,
    );
    const hasSiblingAccounts = accounts.length > 1;
    const tabs =
      accounts.length > 0
        ? accounts.map((account) => ({
            instanceId: account.instanceId,
            label: hasSiblingAccounts
              ? providerAccountQualifiedLabel(option.label, account.label)
              : account.isDefault
                ? option.label
                : account.label,
            name: hasSiblingAccounts ? account.label : null,
            dotted: hasSiblingAccounts && !account.isDefault,
            accentColor: account.accentColor,
            iconDataUrl: account.iconDataUrl,
            hideAccountName: account.hideAccountName === true,
          }))
        : [
            {
              instanceId: option.value,
              label: option.label,
              name: null,
              dotted: false,
              accentColor: undefined,
              iconDataUrl: undefined,
              hideAccountName: false,
            },
          ];
    return tabs.map((tab) => {
      const status = findProviderStatusForInstance({
        providers: input.providers,
        provider: option.value,
        instanceId: tab.instanceId,
      });
      const state = resolveAccountTabState({
        label: tab.label,
        status,
        lockedToSibling:
          input.lockedInstanceId != null && tab.instanceId !== input.lockedInstanceId,
      });
      return {
        provider: option.value,
        instanceId: tab.instanceId,
        label: tab.label,
        name: tab.name,
        dotted: tab.dotted,
        accentColor: tab.accentColor,
        iconDataUrl: tab.iconDataUrl,
        hideAccountName: tab.hideAccountName,
        identity: providerAccountIdentityLabel(status),
        unavailableLabel: state.unavailableLabel,
        blocked: state.blocked,
        setupMessage: state.setupMessage,
        needsSignIn: state.needsSignIn,
      };
    });
  });
}

export function ComposerModelPickerTabs(props: {
  tab: ComposerModelPickerTab;
  providerTabs: ReadonlyArray<ComposerModelPickerProviderTab>;
  onTabChange: (tab: ComposerModelPickerTab) => void;
  onAddProviders?: (() => void) | undefined;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex shrink-0 items-center gap-0.5 border-b border-border p-1.5">
      <SurfaceTabStrip
        role="tablist"
        aria-label={t("chat:modelSources")}
        activeKey={props.tab}
        className="-my-1 flex-1 gap-0.5 py-1"
      >
        <PickerTabButton
          label={t("chat:starred")}
          active={props.tab === STARRED_TAB}
          onSelect={() => props.onTabChange(STARRED_TAB)}
        >
          <StarFilledIcon aria-hidden="true" className="size-3.5" />
        </PickerTabButton>
        {props.providerTabs.map((providerTab) => {
          return (
            <PickerTabButton
              key={providerTab.instanceId}
              label={providerTab.label}
              tooltip={
                providerTab.unavailableLabel ??
                (providerTab.identity
                  ? `${providerTab.label} · ${providerTab.identity}`
                  : providerTab.label)
              }
              active={props.tab === providerTab.instanceId}
              disabled={providerTab.blocked}
              accentColor={normalizeProviderAccentColor(providerTab.accentColor)}
              onSelect={() => props.onTabChange(providerTab.instanceId)}
            >
              <ProviderAccountIcon
                provider={providerTab.provider}
                iconDataUrl={providerTab.iconDataUrl}
                className={cn(
                  "size-4 text-foreground",
                  providerTab.unavailableLabel !== null && "opacity-40",
                )}
              />
              <ProviderAccountDot
                accentColor={providerTab.accentColor}
                always={providerTab.dotted}
                className="absolute top-0.5 left-4.5"
              />
              {providerTab.name &&
              !providerTab.hideAccountName &&
              props.tab === providerTab.instanceId ? (
                <span className="max-w-20 truncate text-ui-sm">{providerTab.name}</span>
              ) : null}
            </PickerTabButton>
          );
        })}
      </SurfaceTabStrip>
      {props.onAddProviders ? (
        <PickerTabButton
          label={t("chat:addProviders2")}
          tab={false}
          active={false}
          onSelect={props.onAddProviders}
        >
          <PlusIcon aria-hidden="true" className="size-3.5" />
        </PickerTabButton>
      ) : null}
    </div>
  );
}
