import { multiselect, text } from "@clack/prompts";

import { copy } from "./copy.ts";
import { appId, checkCrate, names } from "./names.ts";
import { ALL, PLATFORMS } from "./platforms.ts";
import type { Platform } from "./platforms.ts";
import { asked, interactive, isEmpty, stop } from "./ui.ts";

/** The folder named on the command line, or asked for, and the app's names from it. */
const askFolder = async (given: string | undefined) => {
  const { message, fallback } = copy.folder;
  const folder =
    given ??
    (interactive
      ? asked(await text({ message, placeholder: fallback, defaultValue: fallback }))
      : fallback);
  const app = names(folder);
  if (!isEmpty(app.dir)) stop(copy.errors.notEmpty(folder));
  return { ...app, given: folder };
};

/** `--platforms iphone,android` or `all`, or asked, or all when there's no one to ask. */
const askPlatforms = async (flag: string | undefined): Promise<Platform[]> => {
  if (flag === undefined)
    return interactive
      ? asked(
          await multiselect({
            message: copy.whichPlatforms,
            options: ALL.map((platform) => ({ value: platform, label: PLATFORMS[platform] })),
            initialValues: ["web", "iphone", "android"] as Platform[],
            required: true,
          }),
        )
      : ALL;
  const picked = flag
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = picked.filter((name) => name !== "all" && !(name in PLATFORMS));
  if (unknown.length > 0) stop(copy.errors.unknownPlatforms(unknown));
  if (picked.length === 0) stop(copy.errors.noPlatforms);
  return picked.includes("all") ? ALL : ALL.filter((platform) => picked.includes(platform));
};

export type App = Awaited<ReturnType<typeof ask>>;

/** What to make: from the command line, or asked for what it leaves out. */
export const ask = async (
  folder: string | undefined,
  { id, platforms }: { id?: string; platforms?: string },
) => {
  const app = await askFolder(folder);
  const picks = await askPlatforms(platforms);
  checkCrate(app.name, picks);
  return { ...app, id: appId(id, app.name), picks };
};
