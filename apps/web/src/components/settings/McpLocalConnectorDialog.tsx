import type { McpConnector } from "@synara/contracts";
import { isMcpLoopbackHostname, normalizeMcpConnectorUrl } from "@synara/shared/mcpConnectors";
import { useMutation } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { ensureNativeApi } from "~/nativeApi";
import { t } from "~/i18n";

export function McpLocalConnectorDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUrl: (url: string) => void;
  onConnected: (connector: McpConnector) => void;
}) {
  const formId = useId();
  const [mode, setMode] = useState<"url" | "stdio">("url");
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("[]");
  const [cwd, setCwd] = useState("");
  const [env, setEnv] = useState("");
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: async () => {
      let parsedArgs: unknown;
      let parsedEnv: unknown;
      try {
        parsedArgs = JSON.parse(args);
        parsedEnv = env ? JSON.parse(env) : {};
      } catch {
        throw new Error("Arguments must be a JSON array; environment must be a JSON object.");
      }
      if (!Array.isArray(parsedArgs) || !parsedArgs.every((value) => typeof value === "string"))
        throw new Error("Arguments must be an array of strings.");
      if (
        !parsedEnv ||
        typeof parsedEnv !== "object" ||
        Array.isArray(parsedEnv) ||
        !Object.values(parsedEnv).every((value) => typeof value === "string")
      )
        throw new Error("Environment must map names to strings.");
      return ensureNativeApi().server.connectMcpConnector({
        name,
        command,
        args: parsedArgs as string[],
        env: parsedEnv as Record<string, string>,
        ...(cwd.trim() ? { cwd } : {}),
      });
    },
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (mode === "url") {
      const normalized = normalizeMcpConnectorUrl(url);
      if (!normalized.ok) {
        setError(normalized.reason);
        return;
      }
      if (!isMcpLoopbackHostname(new URL(normalized.url).hostname)) {
        setError("Use a loopback address for a local server.");
        return;
      }
      props.onUrl(normalized.url);
      return;
    }
    try {
      const result = await mutation.mutateAsync();
      if (result.connector) {
        setEnv("");
        props.onConnected(result.connector);
        props.onOpenChange(false);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add the local server.");
    }
  };
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) {
          setEnv("");
          setError(null);
        }
        props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("settings:addLocalServer")}</DialogTitle>
          <DialogDescription>
            {t("settings:connectAnAppOnThisComputerByLoopback")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form id={formId} className="space-y-3 text-ui" onSubmit={(event) => void submit(event)}>
            <label className="block">
              {t("settings:transport")}
              <select
                aria-label={t("settings:localServerTransport")}
                value={mode}
                className="ml-2 rounded border bg-background p-1 text-ui"
                onChange={(event) => setMode(event.target.value as "url" | "stdio")}
              >
                <option value="url">{t("settings:localHttpUrl")}</option>
                <option value="stdio">{t("settings:commandStdio")}</option>
              </select>
            </label>
            {mode === "url" ? (
              <Input
                aria-label={t("settings:localMcpUrl")}
                placeholder="http://127.0.0.1:29979/mcp"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                required
              />
            ) : (
              <>
                <label className="block">
                  {t("settings:name")}
                  <Input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    required
                    maxLength={60}
                  />
                </label>
                <label className="block">
                  {t("settings:command2")}
                  <Input
                    value={command}
                    placeholder="~/.paper/bin/paper"
                    onChange={(event) => setCommand(event.target.value)}
                    required
                  />
                </label>
                <label className="block">
                  {t("settings:argumentsJsonArray")}
                  <Input
                    value={args}
                    placeholder={t("settings:mcp")}
                    onChange={(event) => setArgs(event.target.value)}
                    required
                  />
                </label>
                <label className="block">
                  {t("settings:workingDirectory")}
                  <Input
                    value={cwd}
                    placeholder={t("settings:homeDirectory")}
                    onChange={(event) => setCwd(event.target.value)}
                  />
                </label>
                <label className="block">
                  {t("settings:environmentJsonObjectValuesHidden")}
                  <Input
                    type="password"
                    autoComplete="off"
                    value={env}
                    placeholder={t("settings:apiKey")}
                    onChange={(event) => setEnv(event.target.value)}
                  />
                </label>
                <p className="text-ui-sm text-muted-foreground">
                  {t("settings:addingThisServerRunsTheExactCommandAnd")}
                </p>
              </>
            )}
            {error ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              setEnv("");
              setError(null);
              props.onOpenChange(false);
            }}
          >
            {t("settings:cancel")}
          </Button>
          <Button type="submit" form={formId} disabled={mutation.isPending}>
            {mode === "stdio" ? t("settings:addAndRunServer") : t("settings:continue")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
