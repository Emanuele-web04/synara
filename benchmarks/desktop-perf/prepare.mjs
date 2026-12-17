#!/usr/bin/env node
import { buildName, createTemplates, prepareBuild, useTemplateSet } from "./lib/builds.mjs";

const args = process.argv.slice(2);
const value = (name) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};
const ref = value("ref");
if (!ref) {
  console.error("usage: prepare.mjs --ref <git ref> [--name <build name>] [--templates]");
  process.exit(1);
}
const build = prepareBuild(ref, value("name") ?? buildName(ref));
console.log(
  `[prepare] build ${build.name}: ${build.version} ${build.commit.slice(0, 12)} (${build.buildType})`,
);
if (args.includes("--templates")) {
  useTemplateSet(value("template-set") ?? "default");
  await createTemplates(build, {
    ...(args.includes("--realistic") ? { shape: { realisticThreads: true } } : {}),
  });
}
process.exit(0);
