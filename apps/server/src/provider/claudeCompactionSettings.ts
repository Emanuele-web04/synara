import { readFile } from "node:fs/promises";
import path from "node:path";
import { claudeConfigDirForEnvironment } from "./claudeSessionStore.ts";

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
      // The copy runs without project settings. Skipping these overrides could
      // send the summary request to a different account or endpoint.
      if (Object.hasOwn(settings, "apiKeyHelper")) return false;
      if ("env" in settings && settings.env && typeof settings.env === "object") {
        const keys = Object.keys(settings.env);
        if (
          keys.some((key) => /^(ANTHROPIC_|CLAUDE_CODE_USE_|AWS_|GOOGLE_|HTTPS?_PROXY)/i.test(key))
        ) {
          return false;
        }
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return false;
    }
  }
  return true;
}
