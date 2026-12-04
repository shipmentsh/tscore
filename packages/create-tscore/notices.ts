// Writes THIRD_PARTY_NOTICES.md with the license of each package bundled into dist: @clack/prompts and what it uses.
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const seen = new Map<string, string>();

function visit(name: string, from: string): void {
  const folder = realpathSync(installed(name, from));
  const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
    version: string;
    dependencies?: Record<string, string>;
  };
  const id = `${name}@${manifest.version}`;
  if (seen.has(id)) return;
  const license = readdirSync(folder).find((file) => /^licen[cs]e/i.test(file));
  if (license === undefined) throw new Error(`${id} has no license file`);
  seen.set(id, readFileSync(join(folder, license), "utf8").trim());
  for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency, folder);
}

/** The package's folder in the nearest node_modules above from, as Node finds it. */
function installed(name: string, from: string): string {
  for (let folder = from; ; folder = dirname(folder)) {
    const candidate = join(folder, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dirname(folder) === folder) throw new Error(`can't find ${name} from ${from}`);
  }
}

visit("@clack/prompts", import.meta.dirname);
const sections = [...seen].map(([id, text]) => `## ${id}\n\n\`\`\`\n${text}\n\`\`\``);
writeFileSync(
  join(import.meta.dirname, "THIRD_PARTY_NOTICES.md"),
  `# Third-party notices\n\ndist/index.mjs bundles these packages.\n\n${sections.join("\n\n")}\n`,
);
