import type { AccountBillingStatus, AccountStatus } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useAccount } from "~/hooks/useAccount";
import { getFormatLocale, t } from "~/i18n";
import { ACCOUNT_BILLING_ENABLED } from "~/lib/accountBillingFlag";
import { accountBillingQueryOptions } from "~/lib/accountReactQuery";
import {
  formatBillingPrice,
  isPolarBillingUrl,
  runAccountBillingOperation,
} from "~/lib/accountBilling";
import { accountErrorMessage, readAccountErrorCode } from "~/lib/accountLogic";
import { accountStatusScope } from "~/lib/hosts/controlQueryScope";
import {
  BellIcon,
  BotIcon,
  ChevronRightIcon,
  DeviceComputerIcon,
  DeviceMobileIcon,
  ExternalLinkIcon,
  UserIcon,
} from "~/lib/icons";
import { trackReliabilityIssue } from "~/lib/productAnalytics";
import { ensureNativeApi } from "~/nativeApi";
import { useAccountDialogStore } from "../account/accountDialogStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { cn } from "~/lib/utils";
import { SETTINGS_CARD_CLASS_NAME, SETTINGS_RADIUS_CLASS_NAME } from "~/settingsPanelStyles";
import { SettingsCard, SettingsListRow, SettingsSectionShell } from "./SettingsPanelPrimitives";
import { settleAfter } from "~/lib/settle";

type BillingPlan = AccountBillingStatus["plans"][number];

const ALTO_FEATURES: ReadonlyArray<{
  icon: typeof BellIcon;
  title: string;
  description?: string;
  soon?: boolean;
}> = [
  {
    icon: DeviceComputerIcon,
    title: "Remote from any computer running Synara",
    description: "Steer, approve and ship from another computer.",
  },
  {
    icon: BellIcon,
    title: "Approvals and alerts",
    description: "Know the moment an agent needs you, wherever you are.",
  },
  {
    icon: UserIcon,
    title: "Your page at trysynara.com/@handle",
    description: "Share the activity, models and streaks from your usage.",
  },
  { icon: DeviceMobileIcon, title: "Remote from iPhone and iPad", soon: true },
  {
    icon: BotIcon,
    title: "Mates (Beta)",
    description: "Your crew of coding mates that delegate work, run tasks and report back.",
  },
];

export const SYNARA_PLAN_SECTION_ID = "settings-synara-plan";

export function useOpenSynaraPlan() {
  const navigate = useNavigate();
  return () =>
    void navigate({
      to: "/settings",
      search: { section: "usage", target: SYNARA_PLAN_SECTION_ID },
    });
}

export function useSynaraPlan(): { readonly granted: boolean; readonly open: () => void } | null {
  const { status, me } = useAccount();
  const signedIn = me !== null;
  const query = useQuery({
    ...accountBillingQueryOptions(status),
    enabled: ACCOUNT_BILLING_ENABLED && signedIn,
  });
  const open = useOpenSynaraPlan();
  if (!ACCOUNT_BILLING_ENABLED || !signedIn || query.data?.available !== true) return null;
  return { granted: query.data.access === "granted", open };
}

export function BillingSettingsPanel() {
  const account = useAccount();
  const scope = accountStatusScope(account.status ?? { state: "signed-out" });
  return (
    <BillingAccountPanel
      key={scope}
      status={account.status}
      scope={scope}
      signedOut={account.signedOut === true}
      statusUnavailable={account.statusUnavailable === true}
    />
  );
}

function assertVerifiedBillingRedirect(
  redirect: { readonly environment: AccountBillingStatus["environment"]; readonly url: string },
  environment: AccountBillingStatus["environment"],
): void {
  if (redirect.environment !== environment || !isPolarBillingUrl(redirect.url, environment)) {
    throw new Error("The billing link could not be verified.");
  }
}

function BillingAccountPanel({
  status,
  scope,
  signedOut,
  statusUnavailable,
}: {
  status: AccountStatus | null;
  scope: string;
  signedOut: boolean;
  statusUnavailable: boolean;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const query = useQuery(accountBillingQueryOptions(status));
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; opened: boolean } | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const signedIn = status?.state === "signed-in";
  const billing = query.data;
  const sandbox = billing?.environment === "sandbox";

  const openBilling = async (interval?: "month" | "year") => {
    if (pending || !signedIn || !billing?.available) return;
    setPending(true);
    setMessage(null);
    await settleAfter(
      async () => {
        try {
          const redirect = await runAccountBillingOperation(scope, (account) =>
            interval ? account.billingCheckout({ interval }) : account.billingPortal(),
          );
          if (!mounted.current) return;
          assertVerifiedBillingRedirect(redirect, billing.environment);
          await ensureNativeApi().shell.openExternal(redirect.url);
          if (mounted.current) {
            setMessage({
              text: sandbox
                ? "Test billing opened in your browser."
                : "Billing opened in your browser.",
              opened: true,
            });
          }
        } catch (cause) {
          trackReliabilityIssue("billing.redirect_failed");
          if (mounted.current) {
            const fallback = sandbox
              ? t("settings:testBillingOpenFailed")
              : t("settings:billingOpenFailed");
            setMessage({
              text: readAccountErrorCode(cause) ? accountErrorMessage(cause, fallback) : fallback,
              opened: false,
            });
          }
        }
      },
      () => {
        if (mounted.current) {
          setPending(false);
          void queryClient.invalidateQueries({
            queryKey: accountBillingQueryOptions(status).queryKey,
          });
        }
      },
    );
  };

  return (
    <SettingsSectionShell
      id={SYNARA_PLAN_SECTION_ID}
      title="settings:synaraAltoPro"
      action={
        sandbox ? (
          <Badge variant="outline">{t("settings:sandbox")}</Badge>
        ) : billing?.available ? (
          <span className="px-2 text-ui text-muted-foreground">{t("settings:billedByPolar")}</span>
        ) : undefined
      }
    >
      {!signedIn ? (
        signedOut ? (
          <SettingsCard>
            <SettingsListRow
              title={t("settings:signInToSubscribe")}
              actions={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => useAccountDialogStore.getState().openSignIn()}
                >
                  {t("settings:signIn")}
                </Button>
              }
            />
          </SettingsCard>
        ) : (
          <SettingsCard>
            <SettingsListRow
              title={
                statusUnavailable
                  ? t("settings:yourAccountIsUnavailable")
                  : t("settings:checkingYourAccount")
              }
            />
          </SettingsCard>
        )
      ) : query.isPending ? (
        <SettingsCard>
          <SettingsListRow title={t("settings:loadingPlans")} />
        </SettingsCard>
      ) : query.isError ? (
        <SettingsCard>
          <SettingsListRow
            title={t("settings:couldntLoadPlans")}
            actions={
              <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
                {t("settings:sshTryAgain")}
              </Button>
            }
          />
        </SettingsCard>
      ) : !billing?.available ? (
        <SettingsCard>
          <SettingsListRow
            title={
              sandbox
                ? t("settings:testBillingIsNotConfigured")
                : t("settings:billingIsNotConfigured")
            }
          />
        </SettingsCard>
      ) : (
        <>
          {billing.canCheckout ? (
            <>
              <p className="px-2 text-ui text-muted-foreground">
                {t("settings:everythingOnThisComputerStaysFreeAltoAdds")}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {sortPlans(billing.plans).map((plan) => (
                  <PlanCard
                    key={plan.interval}
                    plan={plan}
                    plans={billing.plans}
                    disabled={pending}
                    onChoose={() => void openBilling(plan.interval)}
                  />
                ))}
              </div>
              <AltoFeatureList />
              <p className="px-2 text-ui-sm text-muted-foreground">
                {t("settings:checkoutOpensInYourBrowser")}
              </p>
            </>
          ) : billing.access === "granted" ? (
            <ActiveAltoCard
              billing={billing}
              disabled={pending}
              onManage={() => void openBilling()}
              onOpenSection={(section) => void navigate({ to: "/settings", search: { section } })}
            />
          ) : (
            <SettingsCard>
              <SettingsListRow
                title={t("settings:free")}
                actions={
                  billing.canManage ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => void openBilling()}
                    >
                      {t("settings:manage")}
                    </Button>
                  ) : null
                }
              />
            </SettingsCard>
          )}
          {billing.canCheckout && billing.canManage ? (
            <button
              type="button"
              className="self-start px-2 text-ui-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-64"
              disabled={pending}
              onClick={() => void openBilling()}
            >
              {t("settings:manageBilling")}
            </button>
          ) : null}
        </>
      )}
      {message ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          {message.text}
          {message.opened ? (
            <>
              {" "}
              <button
                type="button"
                className="text-foreground underline-offset-2 hover:underline disabled:opacity-64"
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                {t("settings:refresh")}
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </SettingsSectionShell>
  );
}

function sortPlans(plans: ReadonlyArray<BillingPlan>): BillingPlan[] {
  return plans.toSorted((a, b) =>
    a.interval === b.interval ? 0 : a.interval === "month" ? -1 : 1,
  );
}

function yearlySavingsPercent(plans: ReadonlyArray<BillingPlan>): number | null {
  const monthly = plans.find((plan) => plan.interval === "month");
  const yearly = plans.find((plan) => plan.interval === "year");
  if (!monthly || !yearly || monthly.currency !== yearly.currency || monthly.amountMinor <= 0) {
    return null;
  }
  const percent = Math.round((1 - yearly.amountMinor / (monthly.amountMinor * 12)) * 100);
  return percent > 0 ? percent : null;
}

function PlanCard(props: {
  plan: BillingPlan;
  plans: ReadonlyArray<BillingPlan>;
  disabled: boolean;
  onChoose: () => void;
}) {
  const monthly = props.plan.interval === "month";
  const label = monthly ? "Monthly" : "Yearly";
  const recommended = !monthly || props.plans.length === 1;
  const savings = monthly ? null : yearlySavingsPercent(props.plans);
  const note = monthly
    ? "Billed monthly, plus tax. Cancel anytime."
    : `${formatBillingPrice({ ...props.plan, amountMinor: Math.round(props.plan.amountMinor / 12) })} a month, billed once a year.`;
  return (
    <div
      className={cn(
        "flex flex-col gap-3 p-4",
        recommended
          ? cn(SETTINGS_RADIUS_CLASS_NAME, "border-[1.5px] border-foreground bg-card")
          : SETTINGS_CARD_CLASS_NAME,
      )}
    >
      <div className="flex h-5.5 items-center justify-between gap-2">
        <span className="text-ui font-medium text-foreground">{label}</span>
        {savings ? (
          <Badge variant="info">{t("settings:savePercent", { percent: savings })}</Badge>
        ) : null}
      </div>
      <div className="flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
          {formatBillingPrice(props.plan)}
        </span>
        <span className="text-ui text-muted-foreground">
          / {monthly ? t("settings:month") : t("settings:year")}
        </span>
      </div>
      <p className="text-ui text-muted-foreground">{note}</p>
      <Button
        variant={recommended ? "default" : "outline"}
        size="sm"
        className="mt-auto w-full"
        disabled={props.disabled}
        onClick={props.onChoose}
      >
        {monthly ? t("settings:chooseMonthlyPlan") : t("settings:chooseYearlyPlan")}
      </Button>
    </div>
  );
}

function AltoFeatureList() {
  return (
    <SettingsCard>
      {ALTO_FEATURES.map((feature) => (
        <SettingsListRow
          key={feature.title}
          leading={<feature.icon className="size-4" />}
          title={
            feature.soon ? (
              <span className="text-muted-foreground">{feature.title}</span>
            ) : (
              feature.title
            )
          }
          description={feature.description}
          actions={
            feature.soon ? <Badge variant="outline">{t("settings:comingSoon")}</Badge> : undefined
          }
        />
      ))}
    </SettingsCard>
  );
}

function ActiveAltoCard(props: {
  billing: AccountBillingStatus;
  disabled: boolean;
  onManage: () => void;
  onOpenSection: (section: "connections" | "profile") => void;
}) {
  const { billing } = props;
  const ending = billing.cancelAtPeriodEnd;
  const date = billing.validUntil ? formatPlanDate(billing.validUntil) : null;
  const status = ending
    ? date
      ? `Ends ${date}. Invoices and payment method are in Polar.`
      : "Ends at the end of this period."
    : date
      ? `Renews ${date}. Invoices and payment method are in Polar.`
      : "Invoices and payment method are in Polar.";
  return (
    <SettingsCard>
      <SettingsListRow
        title={
          <span className="flex items-center gap-2">
            <span>{t("settings:altoProPlan")}</span>
            <Badge variant={ending ? "warning" : "info"}>
              {ending ? t("settings:ending") : t("settings:active")}
            </Badge>
          </span>
        }
        description={status}
        actions={
          billing.canManage ? (
            <Button variant="outline" size="sm" disabled={props.disabled} onClick={props.onManage}>
              {t("settings:manage")}
              <ExternalLinkIcon />
            </Button>
          ) : null
        }
      />
      <SettingsListRow
        title={t("settings:remoteApprovalsAndAlerts")}
        description={t("settings:pairYourComputersToReachYourAgentsFrom")}
        actions={
          <Button variant="ghost" size="sm" onClick={() => props.onOpenSection("connections")}>
            {t("settings:connections")}
            <ChevronRightIcon />
          </Button>
        }
      />
      <SettingsListRow
        title={t("settings:publicPage")}
        description={t("settings:shareYourUsageAtTrysynaraComHandle")}
        actions={
          <Button variant="ghost" size="sm" onClick={() => props.onOpenSection("profile")}>
            {t("settings:profile")}
            <ChevronRightIcon />
          </Button>
        }
      />
    </SettingsCard>
  );
}

function formatPlanDate(value: string): string | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString(getFormatLocale(), {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
}
