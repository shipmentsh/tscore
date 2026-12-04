import { join } from "node:path";

import type { Values } from "../args.ts";
import { writeApi } from "../build/apis.ts";
import { buildAppCore, standsIn } from "../build/app-core.ts";
import { loadProject } from "../build/project.ts";
import type { Target } from "../build/targets.ts";
import { fail } from "../errors.ts";
import { checked } from "./checked.ts";

const xcodePlatforms: Record<string, Target> = {
  iphonesimulator: "ios-simulator",
  iphoneos: "ios",
  macosx: "macos",
};

/** tscore xcode: what an Xcode Run Script phase runs, for the platform and configuration Xcode is building. */
export async function xcode(values: Values, [entry]: string[]) {
  const dev = process.env.CONFIGURATION !== "Release";
  const project = loadProject(process.cwd(), entry);
  const target = xcodeTarget();
  const surface = checked(project, standsIn(project, target, dev));
  const generated = join(process.env.SRCROOT ?? ".", process.env.TARGET_NAME ?? "", "Generated");
  writeApi(project, surface, "swift", values.swift ?? generated, dev);
  await buildAppCore(project, surface, target, dev);
}

function xcodeTarget(): Target {
  const platform =
    process.env.PLATFORM_NAME ??
    fail("tscore xcode runs in an Xcode Run Script phase, where Xcode sets PLATFORM_NAME", "usage");
  return (
    xcodePlatforms[platform] ??
    fail(
      `tscore builds for iphoneos, iphonesimulator and macosx, not the Xcode platform ${platform}`,
      "target",
    )
  );
}
