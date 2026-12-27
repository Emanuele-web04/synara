import type { RootOutput } from "../src/cliEntry.ts";
import { Console, Effect } from "effect";
import { CliOutput, GlobalFlag } from "effect/unstable/cli";
import { synaraCli } from "../src/main.ts";
import { version } from "../package.json" with { type: "json" };

const context = { command: synaraCli, commandPath: [synaraCli.name], version };

function render(action: GlobalFlag.Action<boolean>, colors: boolean) {
  return Effect.runSync(
    Effect.gen(function* () {
      const logger = yield* Console.Console;
      let output = "";
      yield* action.run(true, context).pipe(
        Effect.provideService(CliOutput.Formatter, CliOutput.defaultFormatter({ colors })),
        Effect.provideService(Console.Console, {
          ...logger,
          log: (text) => {
            output += text + "\n";
          },
        }),
      );
      return output;
    }),
  );
}

function renderRoot(colors: boolean): RootOutput {
  return { help: render(GlobalFlag.Help, colors), version: render(GlobalFlag.Version, colors) };
}

process.stdout.write(JSON.stringify({ plain: renderRoot(false), color: renderRoot(true) }));
