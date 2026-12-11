import { describe, expect, it } from "vitest";

import {
  MATE_CHAT_STYLE_LINES,
  renderMateContextSection,
  renderMateGreeting,
} from "./matePrompts.ts";

const section = () =>
  renderMateContextSection({
    mate: {
      id: "mate-docs",
      kind: "mate",
      name: "Docs QA",
      role: "Answers questions about the docs",
      scope: { projects: "all", paths: [] },
      scopeProjectNames: [],
      pinnedSkills: [],
    },
    roster: [],
    delegation: { chainNames: [], depth: 0, humanRooted: true },
    controlWithoutAsking: false,
  });

describe("renderMateContextSection", () => {
  it("tells the mate to chat: short messages, progress lines while it works, the answer last", () => {
    const text = section();
    for (const line of MATE_CHAT_STYLE_LINES) expect(text).toContain(line);
    expect(text).toMatch(/messaging app, not a terminal/u);
    expect(text).toMatch(/at most 3 short lines/u);
    expect(text).toMatch(/progress line before a step/u);
    expect(text).toMatch(/last message of a turn is the one that stays/u);
    expect(text).toMatch(/Never shorten errors/u);
  });
});

const TAIL =
  "Ask me for anything in my area: I answer directly or start tasks in their own worktree, and report back when they finish.";

describe("renderMateGreeting", () => {
  it("puts the role in the mate's own words after a full stop", () => {
    expect(
      renderMateGreeting({
        kind: "mate",
        name: "Frontend QA",
        role: "Review the local TypeScript source without editing it.",
      }),
    ).toBe(`I'm Frontend QA. I review the local TypeScript source without editing it. ${TAIL}`);
  });

  it("ends the role with exactly one full stop", () => {
    expect(renderMateGreeting({ kind: "mate", name: "Docs", role: "Read the docs" })).toBe(
      `I'm Docs. I read the docs. ${TAIL}`,
    );
    expect(renderMateGreeting({ kind: "mate", name: "Docs", role: "Read the docs.. " })).toBe(
      `I'm Docs. I read the docs. ${TAIL}`,
    );
  });

  it("keeps an acronym and a first-person role as written", () => {
    expect(renderMateGreeting({ kind: "mate", name: "Q", role: "QA the release notes" })).toBe(
      `I'm Q. I QA the release notes. ${TAIL}`,
    );
    expect(renderMateGreeting({ kind: "mate", name: "Q", role: "I check releases" })).toBe(
      `I'm Q. I check releases. ${TAIL}`,
    );
  });

  const roleOf = (role: string) =>
    renderMateGreeting({ kind: "mate", name: "B", role }).slice("I'm B. ".length, -TAIL.length - 1);

  it("turns a third-person role into the first person", () => {
    expect(roleOf("Keeps the docs index up to date")).toBe("I keep the docs index up to date.");
    expect(roleOf("Ships release tasks")).toBe("I ship release tasks.");
    expect(roleOf("Answers questions about the docs")).toBe("I answer questions about the docs.");
    expect(roleOf("Wrangles the data")).toBe("I wrangle the data.");
  });

  it("conjugates every coordinated verb and leaves plural nouns alone", () => {
    expect(roleOf("Runs the tests and reviews changes")).toBe(
      "I run the tests and review changes.",
    );
    expect(roleOf("Summarizes notes and docs")).toBe("I summarize notes and docs.");
    expect(roleOf("Reads the logs, fixes bugs and opens PRs")).toBe(
      "I read the logs, fix bugs and open PRs.",
    );
    expect(roleOf("Reviews code, docs and tests")).toBe("I review code, docs and tests.");
    expect(roleOf("Writes docs and tests for the API")).toBe("I write docs and tests for the API.");
    expect(roleOf("Builds the app & ships it")).toBe("I build the app & ship it.");
    expect(roleOf("Checks the build then deploys it")).toBe("I check the build then deploy it.");
  });

  it("handles -es, -ies and irregular verbs", () => {
    expect(roleOf("Fixes flaky tests")).toBe("I fix flaky tests.");
    expect(roleOf("Watches the CI and pushes fixes")).toBe("I watch the CI and push fixes.");
    expect(roleOf("Carries the release and tidies the changelog")).toBe(
      "I carry the release and tidy the changelog.",
    );
    expect(roleOf("Analyses crashes")).toBe("I analyse crashes.");
    expect(roleOf("Has access to staging and does the deploys")).toBe(
      "I have access to staging and do the deploys.",
    );
    expect(roleOf("Is the on-call mate and has the pager")).toBe(
      "I am the on-call mate and have the pager.",
    );
    expect(roleOf("Goes through the backlog")).toBe("I go through the backlog.");
  });

  it("names a role that is an area, not a verb", () => {
    expect(roleOf("Web UI in every project")).toBe("I work on web UI in every project.");
    expect(roleOf("Interfaces")).toBe("I work on interfaces.");
    expect(roleOf("Docs")).toBe("I work on docs.");
    expect(roleOf("CI")).toBe("I work on CI.");
    expect(roleOf("TypeScript migration")).toBe("I work on TypeScript migration.");
    expect(roleOf("Release notes and changelogs")).toBe("I work on release notes and changelogs.");
    expect(roleOf("Test coverage")).toBe("I work on test coverage.");
    expect(roleOf("Test the app")).toBe("I test the app.");
    expect(roleOf("Releases the app and reports the result")).toBe(
      "I release the app and report the result.",
    );
  });

  it("skips the role sentence when there is no role", () => {
    expect(renderMateGreeting({ kind: "mate", name: "Helper", role: "  " })).toBe(
      `I'm Helper. ${TAIL}`,
    );
  });

  it("keeps SynMate's own greeting", () => {
    expect(renderMateGreeting({ kind: "main", name: "SynMate", role: "Routes work" })).toMatch(
      /^I'm SynMate\. Ask me for anything: /,
    );
  });
});
