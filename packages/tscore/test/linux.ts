// Runs a check on Linux in a container, built from linux.Dockerfile: Apple's container on a Mac that has it, otherwise
// Docker or Podman. The repo's files are copied in, so the container never writes to this checkout; scriptc, Cargo's
// downloads and the Rust build are kept in volumes between runs.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { which } from "../cli/tools.ts";

const image = "tscore-linux";
const root = join(import.meta.dirname, "..", "..", "..");
const volumes = {
  "tscore-linux-home": "/root/.tscore",
  "tscore-linux-cargo": "/root/.cargo/registry",
  "tscore-linux-bun": "/root/.bun/install/cache",
  "tscore-linux-target": "/work/packages/tscore/test/kitchen/linux/target",
};

/** Runs node with the arguments in /work, the repo's copy, and returns its exit code. */
export async function inLinux(args: string[]): Promise<number> {
  const tool = ["container", "docker", "podman"].find((name) => which(name));
  if (!tool) throw new Error("the Linux check needs Linux, or Apple's container, Docker or Podman");
  const dockerfile = join(import.meta.dirname, "linux.Dockerfile");
  if ((await exec(tool, ["build", "-t", image, "-f", dockerfile, import.meta.dirname])) !== 0)
    throw new Error(`${tool} couldn't build the ${image} image`);
  const script = [
    "set -e",
    "mkdir -p /work && tar -x -C /work && cd /work",
    "bun install --frozen-lockfile",
    "node packages/tscore/cli/index.ts setup",
    `xvfb-run -a node ${args.map((arg) => `'${arg}'`).join(" ")}`,
  ].join("\n");
  const mounts = Object.entries(volumes).flatMap(([name, path]) => ["-v", `${name}:${path}`]);
  const container = spawn(
    tool,
    ["run", "--rm", "-i", "--cpus", "8", "--memory", "20g", ...mounts, image, "sh", "-c", script],
    { stdio: ["pipe", "inherit", "inherit"] },
  );
  const tar = spawn("tar", ["-c", "--no-xattrs", "--null", "-T", "-"], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
  });
  tar.stdout.pipe(container.stdin);
  tar.stdin.end((await files()).join("\0"));
  const [code] = await once(container, "exit");
  return code ?? 1;
}

/** The repo's files, tracked or new, without what .gitignore leaves out and without deleted ones. */
async function files() {
  const git = spawn("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root });
  let out = "";
  git.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
  await once(git, "close");
  return out.split("\0").filter((file) => file && existsSync(join(root, file)));
}

async function exec(command: string, args: string[]) {
  const [code] = await once(spawn(command, args, { stdio: "inherit" }), "exit");
  return code;
}
