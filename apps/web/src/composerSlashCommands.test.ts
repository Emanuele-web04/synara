import { describe, expect, it } from "vitest";
import { THREAD_GOAL_MAX_CHARS } from "@synara/contracts";

import {
  buildGoalSlashCommandPrompt,
  buildReviewPrompt,
  buildSubagentsPrompt,
  DEVIN_BLOCKED_NATIVE_SLASH_COMMANDS,
  canExecuteSideSlashCommand,
  canOfferForkSlashCommand,
  canOfferReviewSlashCommand,
  canOfferSideSlashCommand,
  filterComposerSlashCommands,
  getAvailableComposerSlashCommands,
  hasProviderNativeSlashCommand,
  isBuiltInComposerSlashCommand,
  parseComposerSlashInvocation,
  parseComposerSlashInvocationForCommands,
  parseFastSlashCommandAction,
  parseForkSlashCommandArgs,
  parseGoalSlashCommandArgs,
  parseSideSlashCommandArgs,
  providerSupportsTextNativeReviewCommand,
  shouldHideProviderNativeCommandFromComposerMenu,
} from "./composerSlashCommands";

describe("composerSlashCommands", () => {
  it.each(["codex"] as const)(
    "offers one Synara Computer invocation for %s despite a native name collision",
    (provider) => {
      const commands = getAvailableComposerSlashCommands({
        provider,
        supportsFastSlashCommand: false,
        canOfferCompactCommand: false,
        canOfferReviewCommand: false,
        canOfferForkCommand: false,
        canOfferSideCommand: false,
        canOfferExportCommand: false,
        canOfferDesignCommand: false,
        canOfferSwarmCommand: false,
        providerNativeCommandNames: ["computer-use"],
      });
      expect(commands.filter((command) => command === "computer-use")).toHaveLength(1);
      expect(shouldHideProviderNativeCommandFromComposerMenu(provider, "computer-use")).toBe(true);
      expect(isBuiltInComposerSlashCommand("computer-use")).toBe(true);
    },
  );
  it("filters slash commands by query", () => {
    expect(filterComposerSlashCommands("rev").map((entry) => entry.command)).toEqual(["review"]);
    expect(filterComposerSlashCommands("fast").map((entry) => entry.command)).toEqual(["fast"]);
    expect(filterComposerSlashCommands("auto").map((entry) => entry.command)).toEqual([
      "automation",
    ]);
    expect(filterComposerSlashCommands("feed").map((entry) => entry.command)).toEqual(["feedback"]);
    expect(filterComposerSlashCommands("debug").map((entry) => entry.command)).toEqual(["debug"]);
  });

  it("ranks slash command name matches before description-only matches", () => {
    expect(
      filterComposerSlashCommands("mode", ["fast", "default", "model"]).map(
        (entry) => entry.command,
      ),
    ).toEqual(["model", "fast", "default"]);
  });

  it("parses slash invocations with optional arguments", () => {
    expect(parseComposerSlashInvocation("/computer-use open Notes")).toEqual({
      command: "computer-use",
      args: "open Notes",
    });
    expect(parseComposerSlashInvocation("/review current diff")).toEqual({
      command: "review",
      args: "current diff",
    });
    expect(parseComposerSlashInvocation("/fast")).toEqual({
      command: "fast",
      args: "",
    });
    expect(parseComposerSlashInvocation("/side is this safe?")).toEqual({
      command: "side",
      args: "is this safe?",
    });
    expect(parseComposerSlashInvocation("/automation every 6h check the page")).toEqual({
      command: "automation",
      args: "every 6h check the page",
    });
    expect(parseComposerSlashInvocation("/feedback")).toEqual({
      command: "feedback",
      args: "",
    });
    expect(parseComposerSlashInvocation("/debug")).toEqual({
      command: "debug",
      args: "",
    });
    expect(parseComposerSlashInvocation("/goal first line\nsecond line")).toEqual({
      command: "goal",
      args: "first line\nsecond line",
    });
    expect(parseComposerSlashInvocation("/rename Backend auth")).toEqual({
      command: "rename",
      args: "Backend auth",
    });
    expect(parseComposerSlashInvocation("review")).toBeNull();
  });

  it("does not parse app slash commands that are shadowed by provider-native commands", () => {
    expect(parseComposerSlashInvocationForCommands("/fast", ["clear", "model"])).toBeNull();
    expect(parseComposerSlashInvocationForCommands("/clear", ["clear", "model"])).toEqual({
      command: "clear",
      args: "",
    });
  });

  it("parses /fast actions", () => {
    expect(parseFastSlashCommandAction("/fast")).toBe("toggle");
    expect(parseFastSlashCommandAction("/fast on")).toBe("on");
    expect(parseFastSlashCommandAction("/fast off")).toBe("off");
    expect(parseFastSlashCommandAction("/fast status")).toBe("status");
    expect(parseFastSlashCommandAction("/fast maybe")).toBe("invalid");
    expect(parseFastSlashCommandAction("/review")).toBeNull();
  });

  it("parses /fork target shorthand only", () => {
    expect(parseForkSlashCommandArgs("")).toEqual({
      target: null,
      invalid: false,
    });
    expect(parseForkSlashCommandArgs("local")).toEqual({
      target: "local",
      invalid: false,
    });
    expect(parseForkSlashCommandArgs("  worktree  ")).toEqual({
      target: "worktree",
      invalid: false,
    });
    expect(parseForkSlashCommandArgs("follow up on the bug")).toEqual({
      target: null,
      invalid: true,
    });
    expect(parseForkSlashCommandArgs("local continue here")).toEqual({
      target: null,
      invalid: true,
    });
  });

  it("parses /goal controls, set, and length-limit actions", () => {
    expect(parseGoalSlashCommandArgs("")).toEqual({ action: "show" });
    expect(parseGoalSlashCommandArgs("  CLEAR  ")).toEqual({ action: "clear" });
    expect(parseGoalSlashCommandArgs("pause")).toEqual({ action: "pause" });
    expect(parseGoalSlashCommandArgs("RESUME")).toEqual({ action: "resume" });
    expect(parseGoalSlashCommandArgs(" edit ")).toEqual({ action: "edit" });
    expect(parseGoalSlashCommandArgs("Ship the release safely")).toEqual({
      action: "set",
      goal: "Ship the release safely",
    });
    expect(parseGoalSlashCommandArgs("x".repeat(THREAD_GOAL_MAX_CHARS + 1))).toEqual({
      action: "too-long",
    });
  });

  it.each(["clear", "  CLEAR  ", "-- clear", "--", "first line\nsecond line"])(
    "round-trips a prefilled goal as literal text: %j",
    (goal) => {
      const invocation = parseComposerSlashInvocation(buildGoalSlashCommandPrompt(goal));
      expect(invocation?.command).toBe("goal");
      expect(parseGoalSlashCommandArgs(invocation?.args ?? "")).toEqual({
        action: "set",
        goal: goal.trim(),
      });
    },
  );

  it("keeps an empty Goal prefill ready for literal text and limits the objective length", () => {
    expect(buildGoalSlashCommandPrompt("  ")).toBe("/goal -- ");
    expect(parseGoalSlashCommandArgs("-- ")).toEqual({ action: "show" });
    expect(parseGoalSlashCommandArgs(`-- ${"x".repeat(THREAD_GOAL_MAX_CHARS)}`)).toEqual({
      action: "set",
      goal: "x".repeat(THREAD_GOAL_MAX_CHARS),
    });
    expect(parseGoalSlashCommandArgs(`-- ${"x".repeat(THREAD_GOAL_MAX_CHARS + 1)}`)).toEqual({
      action: "too-long",
    });
    expect(parseGoalSlashCommandArgs("--flag")).toEqual({ action: "set", goal: "--flag" });
  });

  it("only offers /fork for an otherwise empty default composer", () => {
    expect(
      canOfferForkSlashCommand({
        prompt: "",
        imageCount: 0,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
        interactionMode: "default",
      }),
    ).toBe(true);

    expect(
      canOfferForkSlashCommand({
        prompt: "hello",
        imageCount: 0,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
        interactionMode: "default",
      }),
    ).toBe(false);

    expect(
      canOfferForkSlashCommand({
        prompt: "",
        imageCount: 0,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
        interactionMode: "plan",
      }),
    ).toBe(false);
  });

  it("parses an optional leading provider token in /side args", () => {
    const context = {
      currentProvider: "claudeAgent",
      availableTargetProviders: ["codex", "cursor"],
    } as const;
    expect(parseSideSlashCommandArgs("codex is this safe?", context)).toEqual({
      targetProvider: "codex",
      prompt: "is this safe?",
      unavailableProvider: null,
    });
    expect(parseSideSlashCommandArgs("Codex", context)).toEqual({
      targetProvider: "codex",
      prompt: "",
      unavailableProvider: null,
    });
    expect(parseSideSlashCommandArgs("claude compare this", context)).toEqual({
      targetProvider: null,
      prompt: "compare this",
      unavailableProvider: null,
    });
    expect(parseSideSlashCommandArgs("is this safe?", context)).toEqual({
      targetProvider: null,
      prompt: "is this safe?",
      unavailableProvider: null,
    });
    expect(parseSideSlashCommandArgs("", context)).toEqual({
      targetProvider: null,
      prompt: "",
      unavailableProvider: null,
    });
    expect(parseSideSlashCommandArgs("grok compare this", context)).toEqual({
      targetProvider: null,
      prompt: "compare this",
      unavailableProvider: "grok",
    });
  });

  it("only offers /side for a main-thread empty default composer", () => {
    expect(
      canOfferSideSlashCommand({
        prompt: "",
        imageCount: 0,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
        interactionMode: "default",
        isSidechat: false,
      }),
    ).toBe(true);

    expect(
      canOfferSideSlashCommand({
        prompt: "",
        imageCount: 0,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
        interactionMode: "default",
        isSidechat: true,
      }),
    ).toBe(false);
  });

  it("still executes /side when the composer holds provider args", () => {
    expect(
      canExecuteSideSlashCommand({
        imageCount: 0,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
        interactionMode: "default",
        isSidechat: false,
      }),
    ).toBe(true);

    expect(
      canOfferSideSlashCommand({
        prompt: "Codex",
        imageCount: 0,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
        interactionMode: "default",
        isSidechat: false,
      }),
    ).toBe(false);

    expect(
      canExecuteSideSlashCommand({
        imageCount: 1,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
        interactionMode: "default",
        isSidechat: false,
      }),
    ).toBe(false);
  });

  it("only offers /review for an otherwise empty composer", () => {
    expect(
      canOfferReviewSlashCommand({
        prompt: "",
        imageCount: 0,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
      }),
    ).toBe(true);

    expect(
      canOfferReviewSlashCommand({
        prompt: "",
        imageCount: 1,
        terminalContextCount: 0,
        selectedSkillCount: 0,
        selectedMentionCount: 0,
      }),
    ).toBe(false);
  });

  it("builds slash-command canned prompts", () => {
    expect(buildSubagentsPrompt("")).toContain("Run subagents");
    expect(buildSubagentsPrompt("Already there")).toContain("Already there\n\nRun subagents");
    expect(buildReviewPrompt({ target: "changes" })).toContain("uncommitted changes");
    expect(buildReviewPrompt({ target: "base-branch" })).toContain("base branch");
  });

  it("keeps Synara-owned Devin commands and the app-owned Devin goal skin", () => {
    const availableCommands = getAvailableComposerSlashCommands({
      provider: "devin",
      supportsFastSlashCommand: true,
      canOfferCompactCommand: true,
      canOfferReviewCommand: true,
      canOfferForkCommand: true,
      canOfferSideCommand: true,
      canOfferExportCommand: true,
      canOfferDesignCommand: false,
      canOfferSwarmCommand: false,
      providerNativeCommandNames: ["compact", "context", "fast", "goal", "plan", "smart", "status"],
    });

    expect(availableCommands).toEqual(
      expect.arrayContaining([
        "compact",
        "context",
        "fast",
        "plan",
        "smart",
        "status",
        "ask",
        "normal",
      ]),
    );
    expect(availableCommands).toContain("goal");
    const availableCommandSet = new Set(availableCommands);
    expect(
      shouldHideProviderNativeCommandFromComposerMenu("devin", "compact", {
        availableAppCommands: availableCommandSet,
      }),
    ).toBe(true);
    expect(
      shouldHideProviderNativeCommandFromComposerMenu("devin", "goal", {
        availableAppCommands: availableCommandSet,
      }),
    ).toBe(true);
  });

  it("limits Ask/Normal/Smart/Context app commands to Devin", () => {
    const input = {
      supportsFastSlashCommand: true,
      canOfferCompactCommand: true,
      canOfferReviewCommand: true,
      canOfferForkCommand: true,
      canOfferSideCommand: true,
      canOfferExportCommand: true,
      canOfferDesignCommand: false,
      canOfferSwarmCommand: false,
      providerNativeCommandNames: [],
    };
    const devinCommands = getAvailableComposerSlashCommands({ ...input, provider: "devin" });
    expect(devinCommands).toEqual(expect.arrayContaining(["ask", "normal", "smart", "context"]));
    expect(devinCommands).toContain("goal");
    for (const provider of ["codex", "opencode", "claudeAgent"] as const) {
      const commands = getAvailableComposerSlashCommands({ ...input, provider });
      expect(commands).not.toContain("ask");
      expect(commands).not.toContain("normal");
      expect(commands).not.toContain("smart");
      expect(commands).not.toContain("context");
    }
  });

  it("hides blocked Devin account and help commands from the composer menu", () => {
    for (const command of DEVIN_BLOCKED_NATIVE_SLASH_COMMANDS) {
      expect(shouldHideProviderNativeCommandFromComposerMenu("devin", command)).toBe(true);
    }
    expect(shouldHideProviderNativeCommandFromComposerMenu("devin", "mcp")).toBe(false);
    expect(shouldHideProviderNativeCommandFromComposerMenu("devin", "share")).toBe(false);
    expect(shouldHideProviderNativeCommandFromComposerMenu("devin", "recap")).toBe(false);
  });

  it("filters app slash commands when a provider exposes the same command natively", () => {
    const availableCommands = getAvailableComposerSlashCommands({
      provider: "codex",
      supportsFastSlashCommand: true,
      canOfferCompactCommand: true,
      canOfferReviewCommand: true,
      canOfferForkCommand: true,
      canOfferSideCommand: true,
      canOfferExportCommand: true,
      canOfferDesignCommand: false,
      canOfferSwarmCommand: false,
      providerNativeCommandNames: ["fast", "/model", "status"],
    });

    expect(availableCommands).not.toContain("fast");
    expect(availableCommands).not.toContain("model");
    expect(availableCommands).not.toContain("status");
    expect(hasProviderNativeSlashCommand("codex", ["/fast", "model"], "fast")).toBe(true);
    expect(hasProviderNativeSlashCommand("codex", ["/fast", "model"], "/model")).toBe(true);
  });

  it("keeps app-level /review available for codex even when native review exists", () => {
    const availableCommands = getAvailableComposerSlashCommands({
      provider: "codex",
      supportsFastSlashCommand: true,
      canOfferCompactCommand: true,
      canOfferReviewCommand: true,
      canOfferForkCommand: true,
      canOfferSideCommand: true,
      canOfferExportCommand: true,
      canOfferDesignCommand: false,
      canOfferSwarmCommand: false,
      providerNativeCommandNames: ["review"],
    });

    expect(availableCommands).toContain("review");
    expect(shouldHideProviderNativeCommandFromComposerMenu("codex", "review")).toBe(true);
    expect(shouldHideProviderNativeCommandFromComposerMenu("codex", "status")).toBe(false);
  });

  it("keeps app-level /review for opencode and does not treat review as text-native", () => {
    const availableCommands = getAvailableComposerSlashCommands({
      provider: "opencode",
      supportsFastSlashCommand: false,
      canOfferCompactCommand: true,
      canOfferReviewCommand: true,
      canOfferForkCommand: true,
      canOfferSideCommand: true,
      canOfferExportCommand: true,
      canOfferDesignCommand: false,
      canOfferSwarmCommand: false,
      providerNativeCommandNames: ["review", "status"],
    });

    expect(availableCommands).toContain("review");
    expect(shouldHideProviderNativeCommandFromComposerMenu("opencode", "review")).toBe(true);
    expect(providerSupportsTextNativeReviewCommand("opencode", ["review", "status"])).toBe(false);
    expect(providerSupportsTextNativeReviewCommand("opencode", [{ name: "review" }])).toBe(false);
    expect(providerSupportsTextNativeReviewCommand("claudeAgent", ["review"])).toBe(true);
  });

  it("only exposes Synara-owned app commands for claude", () => {
    const commands = getAvailableComposerSlashCommands({
      provider: "claudeAgent",
      supportsFastSlashCommand: true,
      canOfferCompactCommand: true,
      canOfferReviewCommand: true,
      canOfferForkCommand: true,
      canOfferSideCommand: true,
      canOfferExportCommand: true,
      canOfferDesignCommand: true,
      canOfferSwarmCommand: false,
    });

    expect(commands).toEqual([
      "fork",
      "side",
      "design",
      "export",
      "goal",
      "rename",
      "debug",
      "computer-use",
      "default",
      "feedback",
      "automation",
    ]);
  });

  it("omits the app-level /fork command for claude when the composer is not empty", () => {
    expect(
      getAvailableComposerSlashCommands({
        provider: "claudeAgent",
        supportsFastSlashCommand: true,
        canOfferCompactCommand: true,
        canOfferReviewCommand: true,
        canOfferForkCommand: false,
        canOfferSideCommand: true,
        canOfferExportCommand: true,
        canOfferDesignCommand: false,
        canOfferSwarmCommand: false,
      }),
    ).not.toContain("fork");
  });

  it("omits the app-level /export command when no server thread exists", () => {
    expect(
      getAvailableComposerSlashCommands({
        provider: "codex",
        supportsFastSlashCommand: true,
        canOfferCompactCommand: true,
        canOfferReviewCommand: true,
        canOfferForkCommand: true,
        canOfferSideCommand: true,
        canOfferExportCommand: false,
        canOfferDesignCommand: false,
        canOfferSwarmCommand: false,
      }),
    ).not.toContain("export");
  });

  it("keeps app-level /export available even if a provider exposes a native collision", () => {
    const availableCommands = getAvailableComposerSlashCommands({
      provider: "claudeAgent",
      supportsFastSlashCommand: true,
      canOfferCompactCommand: true,
      canOfferReviewCommand: true,
      canOfferForkCommand: true,
      canOfferSideCommand: true,
      canOfferExportCommand: true,
      canOfferDesignCommand: false,
      canOfferSwarmCommand: false,
      providerNativeCommandNames: ["export"],
    });

    expect(availableCommands).toContain("export");
    expect(shouldHideProviderNativeCommandFromComposerMenu("claudeAgent", "export")).toBe(true);
  });

  it("keeps native /export visible on surfaces without app-level /export", () => {
    const kanbanAppCommands = new Set(["clear", "default", "plan"]);
    const mainComposerAppCommands = new Set(["clear", "export", "model"]);

    expect(
      shouldHideProviderNativeCommandFromComposerMenu("claudeAgent", "export", {
        availableAppCommands: kanbanAppCommands,
      }),
    ).toBe(false);
    expect(
      shouldHideProviderNativeCommandFromComposerMenu("claudeAgent", "export", {
        availableAppCommands: mainComposerAppCommands,
      }),
    ).toBe(true);
  });

  it("only offers /compact when Codex compaction is available", () => {
    expect(
      getAvailableComposerSlashCommands({
        provider: "codex",
        supportsFastSlashCommand: true,
        canOfferCompactCommand: true,
        canOfferReviewCommand: true,
        canOfferForkCommand: true,
        canOfferSideCommand: true,
        canOfferExportCommand: true,
        canOfferDesignCommand: false,
        canOfferSwarmCommand: false,
      }),
    ).toContain("compact");

    expect(
      getAvailableComposerSlashCommands({
        provider: "codex",
        supportsFastSlashCommand: true,
        canOfferCompactCommand: false,
        canOfferReviewCommand: true,
        canOfferForkCommand: true,
        canOfferSideCommand: true,
        canOfferExportCommand: true,
        canOfferDesignCommand: false,
        canOfferSwarmCommand: false,
      }),
    ).not.toContain("compact");
  });

  it("treats claude aliases like /reset as provider-native collisions", () => {
    expect(hasProviderNativeSlashCommand("claudeAgent", ["clear"], "reset")).toBe(true);
  });

  it("keeps app-level /fork available on every provider despite native collisions", () => {
    for (const provider of ["claudeAgent", "codex"] as const) {
      const availableCommands = getAvailableComposerSlashCommands({
        provider,
        supportsFastSlashCommand: true,
        canOfferCompactCommand: true,
        canOfferReviewCommand: true,
        canOfferForkCommand: true,
        canOfferSideCommand: true,
        canOfferExportCommand: true,
        canOfferDesignCommand: false,
        canOfferSwarmCommand: false,
        providerNativeCommandNames: ["fork", "branch"],
      });

      expect(availableCommands).toContain("fork");
      expect(shouldHideProviderNativeCommandFromComposerMenu(provider, "fork")).toBe(true);
      expect(shouldHideProviderNativeCommandFromComposerMenu(provider, "branch")).toBe(false);
      expect(hasProviderNativeSlashCommand(provider, ["branch"], "fork")).toBe(false);
    }
  });

  it("offers Synara's /design on every provider over Claude's artifact /design", () => {
    for (const provider of ["claudeAgent", "codex"] as const) {
      const availableCommands = getAvailableComposerSlashCommands({
        provider,
        supportsFastSlashCommand: true,
        canOfferCompactCommand: true,
        canOfferReviewCommand: true,
        canOfferForkCommand: true,
        canOfferSideCommand: true,
        canOfferExportCommand: true,
        canOfferDesignCommand: true,
        canOfferSwarmCommand: false,
        providerNativeCommandNames: ["design", "slides"],
      });

      expect(availableCommands.filter((command) => command === "design")).toHaveLength(1);
      expect(shouldHideProviderNativeCommandFromComposerMenu(provider, "design")).toBe(true);
      expect(shouldHideProviderNativeCommandFromComposerMenu(provider, "slides")).toBe(false);
    }
    expect(parseComposerSlashInvocation("/design a pricing page")).toEqual({
      command: "design",
      args: "a pricing page",
    });
  });

  it("offers /swarm only where a swarm can run, over a native command of the same name", () => {
    const commandsWith = (provider: "claudeAgent" | "codex", canOfferSwarmCommand: boolean) =>
      getAvailableComposerSlashCommands({
        provider,
        supportsFastSlashCommand: true,
        canOfferCompactCommand: true,
        canOfferReviewCommand: true,
        canOfferForkCommand: true,
        canOfferSideCommand: true,
        canOfferExportCommand: true,
        canOfferDesignCommand: false,
        canOfferSwarmCommand,
        providerNativeCommandNames: ["swarm"],
      });
    for (const provider of ["claudeAgent", "codex"] as const) {
      expect(commandsWith(provider, true)).toContain("swarm");
      expect(commandsWith(provider, false)).not.toContain("swarm");
      expect(shouldHideProviderNativeCommandFromComposerMenu(provider, "swarm")).toBe(true);
    }
  });

  it("keeps Claude's /design where Synara Design is not offered", () => {
    expect(
      getAvailableComposerSlashCommands({
        provider: "claudeAgent",
        supportsFastSlashCommand: true,
        canOfferCompactCommand: true,
        canOfferReviewCommand: true,
        canOfferForkCommand: true,
        canOfferSideCommand: true,
        canOfferExportCommand: true,
        canOfferDesignCommand: false,
        canOfferSwarmCommand: false,
      }),
    ).not.toContain("design");
    expect(
      shouldHideProviderNativeCommandFromComposerMenu("claudeAgent", "design", {
        availableAppCommands: new Set(["fork", "goal"]),
      }),
    ).toBe(false);
  });
});
