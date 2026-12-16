import { readFile } from "node:fs/promises";
import path from "node:path";
import { claudeConfigDirForEnvironment } from "./claudeSessionStore.ts";

export function hasClaudeRoutingOverrides(settings: object): boolean {
  if (
    [
      "apiKeyHelper",
      "proxyAuthHelper",
      "awsCredentialExport",
      "awsAuthRefresh",
      "gcpAuthRefresh",
      "forceLoginMethod",
      "forceLoginOrgUUID",
      "forceLoginGatewayUrl",
      "allowedProviders",
    ].some((key) => Object.hasOwn(settings, key))
  )
    return true;
  return (
    "env" in settings &&
    !!settings.env &&
    typeof settings.env === "object" &&
    Object.keys(settings.env).some((key) =>
      /^(ANTHROPIC_|CLAUDE_CODE_|AWS_|GOOGLE_|CLOUDSDK_|AZURE_|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS)/i.test(
        key,
      ),
    )
  );
}

export async function allowsClaudeCompactionCopy(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const files = new Set([path.join(claudeConfigDirForEnvironment(env), "settings.json")]);
  let directory = path.resolve(cwd);
  for (;;) {
    files.add(path.join(directory, ".claude", "settings.json"));
    files.add(path.join(directory, ".claude", "settings.local.json"));
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  for (const file of files) {
    try {
      const settings: unknown = JSON.parse(await readFile(file, "utf8"));
      if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
      if (
        Object.hasOwn(settings, "precomputeCompactionEnabled") ||
        ("autoCompactEnabled" in settings && settings.autoCompactEnabled === false)
      ) {
        return false;
      }
      if (hasClaudeRoutingOverrides(settings)) return false;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return false;
    }
  }
  return true;
}
