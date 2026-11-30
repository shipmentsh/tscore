// scriptc can't compile a union of a class and a record, so Headers is made from a record only.
export type HeadersInit = Record<string, string>;

export class Headers {
  private list: [string, string][] = [];

  constructor(init?: HeadersInit) {
    if (init === undefined) return;
    for (const [name, value] of Object.entries(init)) this.append(name, value);
  }

  append(name: string, value: string): void {
    this.list.push([name.toLowerCase(), value]);
  }

  set(name: string, value: string): void {
    this.delete(name);
    this.append(name, value);
  }

  get(name: string): string | null {
    const key = name.toLowerCase();
    const values = this.list.filter((entry) => entry[0] === key).map((entry) => entry[1]);
    return values.length === 0 ? null : values.join(", ");
  }

  has(name: string): boolean {
    return this.get(name) !== null;
  }

  delete(name: string): void {
    const key = name.toLowerCase();
    this.list = this.list.filter((entry) => entry[0] !== key);
  }

  entries(): [string, string][] {
    return this.list.slice();
  }

  /** Each Set-Cookie header on its own, which get() would join with commas. */
  getSetCookie(): string[] {
    return this.list.filter((entry) => entry[0] === "set-cookie").map((entry) => entry[1]);
  }

  forEach(run: (value: string, name: string) => void): void {
    for (const [name, value] of this.list) run(value, name);
  }
}

export function copyOf(headers: Headers | undefined): Headers {
  const copy = new Headers();
  if (headers !== undefined)
    for (const [name, value] of headers.entries()) copy.append(name, value);
  return copy;
}
