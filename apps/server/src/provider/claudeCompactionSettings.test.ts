import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { allowsClaudeCompactionCopy } from "./claudeCompactionSettings.ts";

it.each([
  ["settings.json", '{"awsCredentialExport":"helper"}'],
  [".claude/settings.json", '{"awsAuthRefresh":"helper"}'],
  [".claude/settings.local.json", '{"gcpAuthRefresh":"helper"}'],
  ["settings.json", '{"proxyAuthHelper":"helper"}'],
  ["settings.json", '{"forceLoginOrgUUID":"org"}'],
  ["settings.json", '{"precomputeCompactionEnabled":false}'],
  ["settings.json", '{"precomputeCompactionEnabled":true}'],
  [".claude/settings.json", '{"apiKeyHelper":"account-helper"}'],
  [".claude/settings.local.json", '{"env":{"ANTHROPIC_BASE_URL":"https://example.invalid"}}'],
  [".claude/settings.local.json", '{"autoCompactEnabled":false}'],
  [".claude/settings.local.json", "{"],
])("skips compaction for %s containing %s", async (file, contents) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "claude-compaction-"));
  try {
    const env = { CLAUDE_CONFIG_DIR: home };
    const cwd = path.join(home, "project", "nested");
    const settings = path.join(home, file);
    await mkdir(path.dirname(settings), { recursive: true });
    expect(await allowsClaudeCompactionCopy(cwd, env)).toBe(true);
    await writeFile(settings, contents);
    expect(await allowsClaudeCompactionCopy(cwd, env)).toBe(false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
