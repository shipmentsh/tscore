import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import type { CoreMessage } from "./messages.ts";

/** Secrets and key-value files: in memory, or as files under storage named as hosts/PROTOCOL.md says. */
export class Stored {
  private memory = new Map<string, string>();
  private storage: string | undefined;

  constructor(storage: string | undefined) {
    this.storage = storage;
  }

  /** Runs a get, set or delete in a folder, and gives its answer. */
  run(folder: string, message: CoreMessage): string {
    if (message.op.endsWith(".keys")) return JSON.stringify(this.keys(folder));
    const name = message.name ?? "";
    const key = `${folder}/${name}`;
    const dir = this.storage ? join(this.storage, folder) : null;
    if (message.op.endsWith(".get"))
      return JSON.stringify(dir ? read(dir, name) : (this.memory.get(key) ?? null));
    if (message.op.endsWith(".set")) {
      if (dir) write(dir, name, message.value ?? "");
      else this.memory.set(key, message.value ?? "");
    } else if (dir) rmSync(join(dir, fileOf(name).file), { force: true });
    else this.memory.delete(key);
    return "null";
  }

  private keys(folder: string): string[] {
    if (this.storage === undefined)
      return [...this.memory.keys()]
        .filter((key) => key.startsWith(`${folder}/`))
        .map((key) => key.slice(folder.length + 1))
        .sort();
    const dir = join(this.storage, folder);
    if (!existsSync(dir)) return [];
    const names: string[] = [];
    for (const file of readdirSync(dir)) {
      if (/^k(?:[0-9a-f]{2})*$/.test(file))
        names.push(Buffer.from(file.slice(1), "hex").toString());
      else if (/^h[0-9a-f]{64}$/.test(file)) {
        const named = split(readFileSync(join(dir, file)));
        if (named !== null) names.push(named.name);
      }
    }
    return names.sort();
  }
}

/** `k` and the name in hex, or `h` and its SHA-256 when that's too long, with the name at the file's start. */
function fileOf(name: string): { file: string; header: Buffer } {
  const bytes = Buffer.from(name);
  const file = `k${bytes.toString("hex")}`;
  if (file.length <= 200) return { file, header: Buffer.alloc(0) };
  const hash = createHash("sha256").update(bytes).digest("hex");
  return { file: `h${hash}`, header: Buffer.concat([Buffer.from(`${bytes.length}\n`), bytes]) };
}

function split(data: Buffer): { name: string; value: Buffer } | null {
  const end = data.indexOf(10);
  const length = Number(data.toString("utf8", 0, Math.max(end, 0)));
  if (end < 1 || !Number.isInteger(length) || end + 1 + length > data.length) return null;
  return {
    name: data.toString("utf8", end + 1, end + 1 + length),
    value: data.subarray(end + 1 + length),
  };
}

function read(dir: string, name: string): string | null {
  const { file, header } = fileOf(name);
  const path = join(dir, file);
  if (!existsSync(path)) return null;
  const data = readFileSync(path);
  if (header.length === 0) return data.toString();
  const named = split(data);
  return named?.name === name ? named.value.toString() : null;
}

/** Written beside the file, then moved over it, so a reader never sees half a value. */
function write(dir: string, name: string, value: string): void {
  const { file, header } = fileOf(name);
  mkdirSync(dir, { recursive: true });
  const partial = join(dir, `t${file}-${process.pid}`);
  writeFileSync(partial, Buffer.concat([header, Buffer.from(value)]));
  renameSync(partial, join(dir, file));
}
