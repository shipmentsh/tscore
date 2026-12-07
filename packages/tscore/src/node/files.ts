import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";

import { appSegments } from "../host/paths.ts";
import type { CoreMessage } from "./messages.ts";
import { appFile, made } from "./sqlite.ts";

const WRITING = ".new#";

/** The core's files: under storage, or in memory without it. */
export class Files {
  private memory = new Map<string, string>();
  private storage: string | undefined;

  constructor(storage: string | undefined) {
    this.storage = storage;
  }

  /** Runs a file.read, write, list or delete request, and gives its answer. */
  run(message: CoreMessage): string {
    const path = message.path ?? "";
    if (!this.storage) return this.inMemory(message, path);
    const file = appFile(this.storage, path);
    switch (message.op) {
      case "file.read":
        return JSON.stringify(
          statSync(file, { throwIfNoEntry: false })?.isFile()
            ? readFileSync(file).toString("base64")
            : null,
        );
      case "file.write": {
        const next = `${made(file)}${WRITING}`;
        try {
          writeFileSync(next, Buffer.from(message.data ?? "", "base64"));
          renameSync(next, file);
        } catch (error) {
          rmSync(next, { force: true });
          throw error;
        }
        return "null";
      }
      case "file.list":
        return JSON.stringify(
          existsSync(file)
            ? readdirSync(file)
                .filter((name) => !name.endsWith(WRITING))
                .sort()
            : [],
        );
      default:
        rmSync(file, { recursive: true, force: true });
        return "null";
    }
  }

  private inMemory(message: CoreMessage, path: string): string {
    appSegments(path);
    const under = (key: string) => key.startsWith(`${path}/`);
    switch (message.op) {
      case "file.read":
        return JSON.stringify(this.memory.get(path) ?? null);
      case "file.write":
        this.memory.set(path, message.data ?? "");
        return "null";
      case "file.list":
        return JSON.stringify(
          [
            ...new Set(
              [...this.memory.keys()]
                .filter(under)
                .map((key) => key.slice(path.length + 1).split("/")[0]!),
            ),
          ].sort(),
        );
      default:
        for (const key of this.memory.keys())
          if (key === path || under(key)) this.memory.delete(key);
        return "null";
    }
  }
}
