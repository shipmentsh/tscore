import { CoreError } from "./errors.ts";

/** An app:/ path's names, refusing one that leaves the app's storage: an empty, . or .. name, one with a backslash, NUL or colon, or no app:/ at all. */
export function appSegments(path: string): string[] {
  const parts = path.startsWith("app:/") ? path.slice(5).split("/") : [""];
  if (parts.some((part) => part === "" || part === "." || part === ".." || /[\\\0:]/.test(part)))
    throw new CoreError(
      "invalid",
      `${path} must start with app:/ and name a place in the app's storage`,
    );
  return parts;
}
