import { parseArgs } from "node:util";

import { copy } from "./copy.ts";
import { stop } from "./ui.ts";

export const args = () => {
  try {
    return parseArgs({
      allowPositionals: true,
      allowNegative: true,
      options: {
        platforms: { type: "string" },
        id: { type: "string" },
        install: { type: "boolean", default: true },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    return stop(copy.errors.option((error as Error).message));
  }
};
