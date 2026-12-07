import fs from "node:fs";
import path from "node:path";

/** Every file and folder under `dir`, deepest first. */
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? [...walk(file), file] : [file];
  });

/** Renames hello to the new app in these folders' and files' text and paths. core/ keeps its own words. */
export const rename = (
  dir: string,
  places: string[],
  { name, pascal, id }: { name: string; pascal: string; id: string },
) => {
  const words: Record<string, string> = {
    "dev.tscore.Hello": `${id.slice(0, id.lastIndexOf(".") + 1)}${pascal}`,
    "dev.tscore.hello": id,
    "dev/tscore/hello": id.replaceAll(".", "/"),
    Hello: pascal,
    hello: name,
  };
  // One pass, so a new name that contains hello isn't renamed again.
  const swap = (text: string) =>
    text.replace(
      /dev\.tscore\.Hello|dev\.tscore\.hello|dev\/tscore\/hello|Hello|hello/g,
      (word) => words[word]!,
    );
  for (const place of places.map((entry) => path.join(dir, entry)))
    for (const file of fs.statSync(place).isDirectory() ? walk(place) : [place]) {
      if (fs.statSync(file).isDirectory() || /\.(jar|png|jpg|ico|webp)$/.test(file)) continue;
      const before = fs.readFileSync(file, "utf8");
      const after = swap(before);
      if (after !== before) fs.writeFileSync(file, after);
    }

  // Kotlin's folders follow the package.
  const kotlin = path.join(dir, "android/app/src/main/kotlin");
  if (fs.existsSync(path.join(kotlin, "dev/tscore/hello"))) {
    const moving = path.join(kotlin, ".moving");
    fs.renameSync(path.join(kotlin, "dev/tscore/hello"), moving);
    fs.rmSync(path.join(kotlin, "dev"), { recursive: true });
    const to = path.join(kotlin, ...id.split("."));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(moving, to);
  }
  for (const file of walk(dir).filter((file) => path.basename(file).includes("Hello")))
    fs.renameSync(
      file,
      path.join(path.dirname(file), path.basename(file).replaceAll("Hello", pascal)),
    );
};
