/** The compiler's errors, without the source it draws under each. */
export function errorLines(output: string): string[] {
  const lines = output.split("\n").filter((line) => /^([^\s|].*:\d+: )?error: /.test(line));
  return [...new Set(lines)];
}
