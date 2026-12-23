import type { McpConnector } from "@synara/contracts";
import type { ReactNode } from "react";

import { McpConnectorGlyph } from "./McpConnectorGlyph";
import { t } from "~/i18n";

export const MCP_CONNECTOR_CARD_CLASS_NAME =
  "min-w-0 rounded-xl border border-border bg-[var(--color-background-elevated-primary)] p-4 text-ui";

export function McpConnectorCardHeader(props: {
  connector: McpConnector;
  subtitle?: string | undefined;
  children?: ReactNode;
}) {
  const { connector } = props;
  const local = connector.transport === "stdio" || connector.transport === "local-http";
  return (
    <div className="flex min-w-0 items-center gap-3">
      <McpConnectorGlyph name={connector.name} url={local ? undefined : connector.url} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-ui-lg font-semibold" title={connector.name}>
            {connector.name}
          </span>
          {connector.presetId === null ? (
            <span className="shrink-0 rounded-md border border-border px-1.5 text-ui-xs text-muted-foreground">
              {t("settings:custom")}
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-ui-sm text-muted-foreground">
          {props.subtitle ?? (local ? t("settings:onThisComputer") : t("settings:remoteServer"))}
        </p>
      </div>
      {props.children}
    </div>
  );
}

export function McpConnectorDetails({ connector }: { connector: McpConnector }) {
  return (
    <div className="space-y-4 text-ui-sm">
      <dl className="space-y-3 [overflow-wrap:anywhere]">
        {connector.transport === "stdio" ? (
          <>
            <div className="space-y-1">
              <dt className="text-ui-xs text-muted-foreground">{t("settings:command2")}</dt>
              <dd>
                <code>{connector.command}</code>
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-ui-xs text-muted-foreground">
                {t("settings:argumentsExactArray")}
              </dt>
              <dd>
                <code>{JSON.stringify(connector.args)}</code>
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-ui-xs text-muted-foreground">{t("settings:workingDirectory")}</dt>
              <dd>{connector.cwd ?? t("settings:homeDirectory")}</dd>
            </div>
            <div className="space-y-1">
              <dt className="text-ui-xs text-muted-foreground">
                {t("settings:environmentKeysValuesHidden")}
              </dt>
              <dd>{connector.envKeys.join(", ") || t("settings:none")}</dd>
            </div>
          </>
        ) : (
          <div className="space-y-1">
            <dt className="text-ui-xs text-muted-foreground">{t("settings:serverUrl")}</dt>
            <dd>{connector.url}</dd>
          </div>
        )}
      </dl>
      <p className="text-ui-xs text-muted-foreground">
        {t("settings:usedByClaudeCodexOpencodeCursorGrokDroid")}
      </p>
    </div>
  );
}
