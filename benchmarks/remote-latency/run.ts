// Usage: bun benchmarks/remote-latency/run.ts --ios=<SynaraIOS checkout> [--tag=after] [--compare=before]
//          [--network=lan|wan] [--scenarios=cold,resume,…] [--dist=<server dist/index.mjs>]
//
// Build both sides first (see README.md). Results land in `<out>/<tag>.json`.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

type Summary = Record<string, { n: number; p50: number; p95: number; max: number }>;

const option = (name: string) =>
  process.argv.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const ios = option("ios");
if (!ios) throw new Error("Pass --ios=<SynaraIOS checkout>");
const output = path.resolve(option("out") ?? path.join(os.tmpdir(), "synara-remote-latency"));
const tag = option("tag") ?? "latest";
// Slow scenarios get their own host, so a full run takes about two minutes.
const groups = option("scenarios")
  ? [option("scenarios")!]
  : ["cold,resume,quickReturn,missed,drop", "send,integrity", "away", "switch"];
const networks = option("network") ? [option("network")!] : ["lan", "wan"];
await fs.mkdir(output, { recursive: true });

const helper = spawnSync("xcrun", ["--find", "swift"], { encoding: "utf8" }).stdout.trim();
const testingHelper = path.resolve(helper, "../../libexec/swift/pm/swiftpm-testing-helper");
const platform = spawnSync("xcrun", ["--sdk", "macosx", "--show-sdk-platform-path"], {
  encoding: "utf8",
}).stdout.trim();
const testBinary = path.join(
  path.resolve(ios),
  "Synara/SynaraCore/.build/release/SynaraCoreTests.xctest/Contents/MacOS/SynaraCoreTests",
);

async function startHost() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-remote-bench-"));
  const dist = option("dist");
  const child = spawn(
    process.execPath,
    [path.join(import.meta.dirname, "host.ts"), directory, ...(dist ? [`--dist=${dist}`] : [])],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const stop = async () => {
    child.kill("SIGTERM");
    await exited;
    await fs.rm(directory, { recursive: true, force: true });
  };
  const ready = await Promise.race([
    new Promise<boolean>((resolve) =>
      child.stdout.on("data", (data) => String(data).includes("ready ") && resolve(true)),
    ),
    exited.then(() => false),
  ]);
  if (ready) return { directory, stop };
  await stop();
  throw new Error("The benchmark host stopped");
}

async function record(directory: string, network: string, scenarios: string): Promise<Summary> {
  const result = path.join(directory, "result.json");
  const phone = spawn(
    testingHelper,
    [
      "--test-bundle-path",
      testBinary,
      "--testing-library",
      "swift-testing",
      "--filter",
      "RemoteLatencyBenchmark",
    ],
    {
      env: {
        ...process.env,
        DYLD_FRAMEWORK_PATH: path.join(platform, "Developer/Library/Frameworks"),
        DYLD_LIBRARY_PATH: path.join(platform, "Developer/usr/lib"),
        SYNARA_REMOTE_BENCH: path.join(directory, "fixture.json"),
        SYNARA_REMOTE_BENCH_OUT: result,
        SYNARA_REMOTE_BENCH_NETWORK: network,
        SYNARA_REMOTE_BENCH_SCENARIOS: scenarios,
      },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  const code = await new Promise((resolve) => phone.once("exit", resolve));
  if (code !== 0) {
    console.error(`${network} ${scenarios}: the phone benchmark exited with ${code}`);
    process.exitCode = 1;
  }
  return JSON.parse(await fs.readFile(result, "utf8")) as Summary;
}

const parts: Summary[] = [];
for (const network of networks) {
  // Seeding is busy work: measure only once every host is idle.
  const hosts = await Promise.all(groups.map(startHost));
  try {
    parts.push(
      ...(await Promise.all(
        hosts.map((host, index) => record(host.directory, network, groups[index]!)),
      )),
    );
  } finally {
    await Promise.all(hosts.map((host) => host.stop()));
  }
}
const summary: Summary = Object.assign({}, ...parts);
await fs.writeFile(path.join(output, `${tag}.json`), JSON.stringify(summary, null, 2));

const compare = option("compare");
const before: Summary = compare
  ? JSON.parse(await fs.readFile(path.join(output, `${compare}.json`), "utf8"))
  : {};
const cell = (value?: { p50: number; p95: number }) =>
  value ? `${Math.round(value.p50)} / ${Math.round(value.p95)}` : "";
console.log(`| Metric | ${compare ? `${compare} | ` : ""}${tag} (p50 / p95) |`);
console.log(`| --- | ${compare ? "---: | " : ""}---: |`);
for (const metric of [...new Set([...Object.keys(before), ...Object.keys(summary)])].toSorted())
  console.log(
    `| ${metric} | ${compare ? `${cell(before[metric])} | ` : ""}${cell(summary[metric])} |`,
  );
