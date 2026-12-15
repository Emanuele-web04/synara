import { describe, expect, it } from "vitest";

import {
  getAgentMentionAliases,
  getAgentMentionAutocompleteAliases,
  resolveAgentAlias,
} from "./agentMentions";

describe("agentMentions", () => {
  it("keeps compatibility aliases resolvable even when hidden from autocomplete", () => {
    const codexCompatAlias = resolveAgentAlias("codex", "codex");
    const claudeCompatAlias = resolveAgentAlias("reviewer", "claudeAgent");

    expect(getAgentMentionAliases("codex").map(({ alias }) => alias)).toContain("codex");
    expect(getAgentMentionAliases("codex").map(({ alias }) => alias)).toContain("5.3-spark");
    expect(getAgentMentionAliases("codex").map(({ alias }) => alias)).toContain("5.4-mini");
    expect(getAgentMentionAliases("claudeAgent").map(({ alias }) => alias)).toContain("reviewer");
    expect(getAgentMentionAliases("claudeAgent").map(({ alias }) => alias)).toContain("planner");
    const codexAutocomplete = getAgentMentionAutocompleteAliases("codex").map(({ alias }) => alias);
    expect(codexAutocomplete).toEqual(expect.arrayContaining(["5.3-codex", "spark", "mini"]));
    for (const hidden of ["codex", "5.3-spark", "5.4-mini"]) {
      expect(codexAutocomplete).not.toContain(hidden);
    }
    expect(
      new Set(getAgentMentionAutocompleteAliases("codex").map(({ model }) => model)).size,
    ).toBe(codexAutocomplete.length);

    expect(codexCompatAlias?.kind).toBe("model");
    expect(codexCompatAlias?.provider).toBe("codex");
    expect(codexCompatAlias?.kind === "model" ? codexCompatAlias.model : null).toBe(
      "gpt-5.3-codex",
    );
    expect(claudeCompatAlias?.kind).toBe("claude-subagent");
    expect(claudeCompatAlias?.provider).toBe("claudeAgent");
    expect(claudeCompatAlias?.kind === "claude-subagent" ? claudeCompatAlias.agentName : null).toBe(
      "review",
    );
  });
});
