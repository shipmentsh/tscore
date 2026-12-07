import path from "node:path";

import { copy } from "./copy.ts";
import { stop } from "./ui.ts";

/** Words a JVM package segment can't be, as the Android app's package comes from the id. */
const KEYWORDS = new Set(
  `as break class continue do else false for fun if in interface is null object package return
  super this throw true try typealias typeof val var when while abstract boolean byte case catch
  char const default double enum extends final finally float goto implements import instanceof int
  long native new private protected public short static switch synchronized throws transient void
  volatile`.split(/\s+/),
);

/** Words Cargo refuses as a package name, which the Linux app's is. */
const RUST_KEYWORDS = new Set(
  `abstract as async await become box break const continue crate do dyn else enum extern false
  final fn for gen if impl in let loop macro match mod move mut override priv pub ref return self
  static struct super trait true try type typeof unsafe unsized use virtual where while yield`.split(
    /\s+/,
  ),
);

/** Stops when the Linux app is picked and its package can't be named after the folder. */
export const checkCrate = (name: string, picks: string[]) => {
  if (picks.includes("linux") && RUST_KEYWORDS.has(name)) stop(copy.errors.reservedName(name));
};

/** The app's names from its folder: my-app, my_app for code, MyApp for types. */
export const names = (given: string) => {
  const dir = path.resolve(given);
  const folder = path.basename(dir).toLowerCase();
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(folder)) stop(copy.errors.name(path.basename(dir)));
  if (folder === "tscore") stop(copy.errors.ownName(folder));
  const name = folder.replaceAll("-", "_");
  const pascal = name.replace(/(^|_)([a-z0-9])/g, (_, __, letter: string) => letter.toUpperCase());
  return { dir, folder, name, pascal };
};

/** `--id`, or com.example.<name>, checked for Apple and Android. */
export const appId = (given: string | undefined, name: string) => {
  const suggested = `com.example.${name.replaceAll("_", "")}`;
  const id = given ?? (KEYWORDS.has(name.replaceAll("_", "")) ? `${suggested}app` : suggested);
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(id)) stop(copy.errors.id(id, suggested));
  const reserved = id.split(".").filter((part) => KEYWORDS.has(part));
  if (reserved.length > 0) stop(copy.errors.keywordId(id, reserved));
  return id;
};
