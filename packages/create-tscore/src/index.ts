#!/usr/bin/env node
import { intro, log, note, outro } from "@clack/prompts";

import { args } from "./args.ts";
import { ask } from "./ask.ts";
import { copy } from "./copy.ts";
import { install, nextSteps } from "./install.ts";
import { makeApp } from "./make.ts";
import { labels } from "./platforms.ts";
import { stop } from "./ui.ts";

async function create() {
  const { values, positionals } = args();
  if (values.help) return void process.stdout.write(copy.help);

  intro(copy.intro);
  const app = await ask(positionals[0], values);
  makeApp(app);
  log.success(copy.made(app.given, labels(app.picks)));
  if (values.install) install(app.dir, app.given);
  note(nextSteps(app, values.install), copy.next.title);
  outro(copy.outro);
}

await create().catch((error: unknown) =>
  stop(error instanceof Error ? error.message : String(error)),
);
