import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Runs a tool to its end. Returns its exit code and what it wrote, stderr first. */
export function run(
  command: string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    signal?: AbortSignal | undefined;
  } = {},
): Promise<{ code: number; output: string; stdout: string }> {
  return new Promise((resolve, reject) => {
    const { file, args, verbatim } = spawnable(command);
    const child = spawn(file, args, {
      ...options,
      windowsVerbatimArguments: verbatim,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({ code: code ?? 1, output: (stderr + stdout).trim(), stdout }),
    );
  });
}

/** Node runs a .bat or .cmd on Windows only through cmd.exe, so it gets cmd.exe and the line, each part quoted. */
export function spawnable(command: string[]): { file: string; args: string[]; verbatim: boolean } {
  if (process.platform !== "win32" || !/\.(bat|cmd)$/i.test(command[0]!))
    return { file: command[0]!, args: command.slice(1), verbatim: false };
  const line = command.map((part) => `"${part.replaceAll('"', '""')}"`).join(" ");
  return {
    file: process.env["ComSpec"] ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    verbatim: true,
  };
}

/** Where a command is on PATH, as a shell would find it. */
export function which(name: string, path = process.env.PATH ?? ""): string | undefined {
  const extensions =
    process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const file = join(dir, name + extension);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {}
    }
  }
}
