#!/usr/bin/env node
// The tscore command: checks and compiles a core, writes its native APIs, and talks to its running debug app.
import { json, parse, usage } from "./args.ts";
import { api } from "./commands/api.ts";
import { build } from "./commands/build.ts";
import { cargo } from "./commands/cargo.ts";
import { check } from "./commands/check.ts";
import { call, state } from "./commands/control.ts";
import { dev } from "./commands/dev.ts";
import { generate } from "./commands/generate.ts";
import { setup } from "./commands/setup.ts";
import { xcframework } from "./commands/xcframework.ts";
import { xcode } from "./commands/xcode.ts";
import { BuildError, fail, messageOf, ToolError } from "./errors.ts";

const commands = {
  dev,
  check,
  api,
  build,
  generate,
  xcframework,
  xcode,
  cargo,
  state,
  call,
  setup,
};

async function main() {
  const { positionals, values } = parse();
  const [command, ...args] = positionals;
  if (!command || values.help) return console.log(usage);
  if (!Object.hasOwn(commands, command))
    fail(`there's no tscore ${command}. tscore --help lists the commands.`, "usage");
  await commands[command as keyof typeof commands](values, args);
}

/** Prints what went wrong, as one JSON line with --json, and exits 1. */
function report(error: unknown) {
  const message = messageOf(error);
  if (json) {
    if (error instanceof BuildError) {
      const { problems, warnings } = error;
      console.log(
        JSON.stringify({ ok: false, problems, ...(warnings.length > 0 ? { warnings } : {}) }),
      );
    } else {
      const id = error instanceof ToolError ? error.id : "internal";
      console.log(JSON.stringify({ ok: false, problems: [{ id, message }] }));
    }
  } else console.error(message);
  process.exit(1);
}

await main().catch(report);
