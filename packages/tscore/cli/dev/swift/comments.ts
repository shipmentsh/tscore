/** Swift with its comments taken out, and its strings left alone. */
export function withoutComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const string = /^(#*)("""|")/.exec(text.slice(i, i + 16));
    if (string) {
      const end = stringEnd(text, i, string[1]!, string[2]!);
      out += text.slice(i, end);
      i = end;
    } else if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
    } else if (text.startsWith("/*", i)) i = blockEnd(text, i);
    else out += text[i++];
  }
  return out;
}

/** Where a string that starts at i ends: its quotes, then as many # as it opened with. */
function stringEnd(text: string, i: number, hashes: string, quotes: string): number {
  const close = quotes + hashes;
  let end = i + hashes.length + quotes.length;
  while (end < text.length && !text.startsWith(close, end))
    end += text[end] === "\\" && hashes === "" ? 2 : 1;
  return end + close.length;
}

/** Where a block comment that starts at i ends, with the ones nested in it. */
function blockEnd(text: string, i: number): number {
  let depth = 0;
  do {
    const mark = text.slice(i, i + 2);
    if (mark === "/*") depth += 1;
    if (mark === "*/") depth -= 1;
    i += mark === "/*" || mark === "*/" ? 2 : 1;
  } while (depth > 0 && i < text.length);
  return i;
}
