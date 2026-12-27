import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { extractInternalLinks, parseFrontmatter } from "./check-docs.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function read(relative) {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

test("durable feature guides are public navigation entries with complete frontmatter", () => {
  const meta = JSON.parse(read("content/docs/features/meta.json"));

  for (const slug of [
    "thread-goals",
    "ios-simulator",
    "subagents",
    "conversation-history",
    "inline-visuals",
    "connectors",
  ]) {
    assert.ok(meta.pages.includes(slug), `${slug} is missing from feature navigation`);
    const frontmatter = parseFrontmatter(read(`content/docs/features/${slug}.mdx`));
    assert.equal(frontmatter.error, undefined, `${slug} has invalid frontmatter`);
    assert.ok(frontmatter.values.title?.trim());
    assert.ok(frontmatter.values.description?.trim());
  }
});

test("the feature map links to the durable v0.7.2 guides", () => {
  const links = extractInternalLinks(read("content/docs/features/overview.mdx"));

  for (const route of [
    "/docs/features/thread-goals",
    "/docs/features/ios-simulator",
    "/docs/workflows/forks",
    "/docs/workflows/debugging",
  ]) {
    assert.ok(links.includes(route), `feature map does not link to ${route}`);
  }
});

test("Stable guides connect parallel work, workspace cleanup and chat media", () => {
  const pages = JSON.parse(read("content/docs/features/meta.json")).pages;
  const overview = extractInternalLinks(read("content/docs/features/overview.mdx"));
  for (const slug of ["swarms", "storage", "synara-design"]) {
    assert.ok(pages.includes(slug));
    assert.ok(overview.includes(`/docs/features/${slug}`));
    assert.equal(parseFrontmatter(read(`content/docs/features/${slug}.mdx`)).error, undefined);
  }
  const commands = read("content/docs/reference/slash-commands.mdx");
  assert.ok(commands.includes("`/swarm <objective>`"));
  assert.ok(extractInternalLinks(commands).includes("/docs/features/swarms"));
  assert.ok(read("content/docs/features/swarms.mdx").includes("remote branch"));
  assert.ok(read("content/docs/features/storage.mdx").includes("ignored files"));
  assert.ok(read("content/docs/features/synara-design.mdx").includes("without a subscription"));
});
