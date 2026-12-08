import type {
  AccountOrdinal,
  ProviderAccountCapabilities,
  ProviderInstanceId,
  SupportedAccountProvider,
} from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  dialogFieldLabelClassName,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { useTranslation } from "~/i18n";
import { controlAccountScope } from "~/lib/hosts/controlQueryScope";
import { providerAccountsQueryKeys } from "~/lib/providerAccountsReactQuery";
import { serverQueryKeys } from "~/lib/serverReactQuery";
import { ensureNativeApi } from "~/nativeApi";

export type ManagedAccountConnectRequest = {
  readonly provider: SupportedAccountProvider;
  readonly label: string;
  readonly capabilities: ProviderAccountCapabilities;
  readonly method: "oauth" | "apiKey" | undefined;
} & (
  | { readonly ordinal: AccountOrdinal; readonly instanceId: ProviderInstanceId }
  | { readonly ordinal?: undefined; readonly instanceId?: undefined }
);

export function ManagedAccountConnectDialog({
  request,
  onClose,
}: {
  readonly request: ManagedAccountConnectRequest;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const queryClient = useQueryClient();
  const oauthSupported = request.capabilities.agent.oauth !== "unsupported";
  const apiKeySupported = request.capabilities.agent.apiKey !== "unsupported";
  const [scope] = useState(controlAccountScope);
  const [method, setMethod] = useState<"oauth" | "apiKey">(
    request.method === "apiKey" && apiKeySupported ? "apiKey" : oauthSupported ? "oauth" : "apiKey",
  );
  const [apiKey, setApiKey] = useState("");
  const [operationId, setOperationId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const statusQuery = useQuery({
    queryKey: [...providerAccountsQueryKeys.all, "connect-status", operationId],
    queryFn: () =>
      ensureNativeApi().providerAccounts.getConnectStatus({ operationId: operationId! }),
    enabled: operationId !== null,
    retry: false,
    gcTime: 0,
    refetchInterval: (query) => {
      if (query.state.status === "error") return false;
      const status = query.state.data?.state;
      return status === undefined || status === "pending" || status === "waiting-for-user"
        ? 2_000
        : false;
    },
  });
  const status = statusQuery.data;
  const waiting =
    operationId !== null &&
    (status === undefined || status.state === "pending" || status.state === "waiting-for-user");
  const succeeded = status?.state === "succeeded";
  const failed = status?.state === "failed" || status?.state === "cancelled";
  const canConnect = method === "oauth" ? oauthSupported : apiKeySupported && !!apiKey.trim();

  const begin = async () => {
    if (busyRef.current || !canConnect || waiting || succeeded) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setOperationId(null);
    const providedKey = apiKey.trim();
    setApiKey("");
    const api = ensureNativeApi().providerAccounts;
    try {
      const snapshot = await api.getSnapshot();
      if (!mounted.current) return;
      const provider = snapshot.providers.find((entry) => entry.provider === request.provider);
      const supported =
        provider !== undefined && provider.capabilities.agent[method] !== "unsupported";
      const stillCurrent =
        request.ordinal === undefined ||
        provider?.accounts.some(
          (account) =>
            account.ordinal === request.ordinal && account.instanceId === request.instanceId,
        );
      if (!supported || !stillCurrent || scope !== controlAccountScope()) {
        throw new Error(t("The account changed. Refresh before signing in."));
      }
      const identity = {
        provider: request.provider,
        ...(request.ordinal === undefined ? {} : { ordinal: request.ordinal }),
      };
      const result = await api.beginConnect(
        method === "oauth"
          ? { kind: "agent-oauth", ...identity }
          : {
              kind: "agent-api-key",
              ...identity,
              apiKey: providedKey,
            },
      );
      if (!mounted.current) {
        if (scope === controlAccountScope()) {
          await api.cancelConnect({ operationId: result.operationId });
        }
        return;
      }
      setOperationId(result.operationId);
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : t("settings:unableToStartSignIn"));
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const close = async () => {
    if (busyRef.current) return;
    if (operationId !== null && waiting) {
      busyRef.current = true;
      setBusy(true);
      try {
        await ensureNativeApi().providerAccounts.cancelConnect({ operationId });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t("Could not cancel sign-in"));
        busyRef.current = false;
        setBusy(false);
        return;
      }
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: providerAccountsQueryKeys.snapshot }),
      queryClient.invalidateQueries({ queryKey: serverQueryKeys.settings() }),
    ]);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && void close()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{request.label}</DialogTitle>
          <DialogDescription>
            {request.ordinal === undefined
              ? t("Sign in to add a managed account. Existing chats keep their assigned login.")
              : t("Sign in to this account. Existing chats keep their assigned login.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {oauthSupported && apiKeySupported && !waiting && !succeeded ? (
              <div role="radiogroup" aria-label={t("Connection method")} className="flex gap-2">
                <Button
                  size="xs"
                  role="radio"
                  aria-checked={method === "oauth"}
                  variant={method === "oauth" ? "secondary" : "outline"}
                  onClick={() => setMethod("oauth")}
                >
                  {t("Browser sign-in")}
                </Button>
                <Button
                  size="xs"
                  role="radio"
                  aria-checked={method === "apiKey"}
                  variant={method === "apiKey" ? "secondary" : "outline"}
                  onClick={() => setMethod("apiKey")}
                >
                  {t("API key")}
                </Button>
              </div>
            ) : null}
            {method === "apiKey" && !waiting && !succeeded ? (
              <form
                className="space-y-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void begin();
                }}
              >
                <label className={dialogFieldLabelClassName} htmlFor={formId}>
                  {t("API key")}
                </label>
                <Input
                  id={formId}
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  disabled={busy}
                  onChange={(event) => setApiKey(event.target.value)}
                />
              </form>
            ) : null}
            {waiting ? (
              <div className="space-y-2 text-ui-sm">
                <div role="status" className="flex items-center gap-2 text-muted-foreground">
                  <Spinner className="size-4" />
                  {status?.state === "waiting-for-user"
                    ? t("Waiting for you to finish signing in…")
                    : t("Starting sign-in…")}
                </div>
                {status?.verificationUrl?.startsWith("https://") ? (
                  <a
                    className="underline"
                    href={status.verificationUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t("Open the sign-in link")}
                  </a>
                ) : null}
                {status?.userCode ? <code className="font-mono">{status.userCode}</code> : null}
              </div>
            ) : null}
            {succeeded ? (
              <p role="status" className="text-ui-sm">
                {method === "apiKey"
                  ? t("API key saved. It will be verified on first use.")
                  : t("Signed in successfully.")}
              </p>
            ) : null}
            {error || statusQuery.isError || failed ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {error ?? status?.error ?? t("Sign-in did not complete.")}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void close()}
          >
            {succeeded ? t("Done") : waiting ? t("Cancel sign-in") : t("Close")}
          </Button>
          {!waiting && !succeeded ? (
            <Button
              type="button"
              size="sm"
              disabled={busy || !canConnect}
              onClick={() => void begin()}
            >
              {t("Sign in")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
