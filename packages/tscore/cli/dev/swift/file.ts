import { isBody, type SwiftSource } from "./read.ts";

/** A file an app was built with, what it is now, and the members its patches replaced. */
export type SwiftFile = {
  file: string;
  /** Its module's swiftc command. */
  swiftc: string[];
  built: SwiftSource;
  now: SwiftSource;
  replaced: Set<string>;
};

/** What a file's saves since its build come to, or why a patch can't hold them. */
export function changesIn({ built, now, replaced }: SwiftFile): string | undefined {
  if (built.rest !== now.rest) return "more than what functions do changed";
  for (const [key, member] of built.members) {
    const current = now.members.get(key);
    if (!current) return `${member.name} changed more than its body, or went`;
    if (current.body !== member.body) replaced.add(key);
  }
}

/** Has every view in these files follow saves from the start: its patch replaces each body with the same one. */
export function followBodies({ built, replaced }: SwiftFile) {
  for (const [key, member] of built.members) if (isBody(member)) replaced.add(key);
}

/** The files, with each module's apart. */
export function modulesOf(files: SwiftFile[]): SwiftFile[][] {
  return [...new Set(files.map(({ swiftc }) => swiftc))].map((module) =>
    files.filter(({ swiftc }) => swiftc === module),
  );
}
