// Bytes on the host wire: JSON carries them as base64, written out here so a compiled core needs nothing from the
// platform for it.
const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const values = new Map<string, number>(letters.split("").map((letter, index) => [letter, index]));

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += letters[a >> 2]! + letters[((a & 3) << 4) | (b >> 4)]!;
    out += i + 1 < bytes.length ? letters[((b & 15) << 2) | (c >> 6)]! : "=";
    out += i + 2 < bytes.length ? letters[c & 63]! : "=";
  }
  return out;
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const clean = text.replace(/=+$/, "");
  const bytes = new Uint8Array((clean.length * 3) >> 2);
  let bits = 0;
  let count = 0;
  let at = 0;
  for (const letter of clean) {
    const value = values.get(letter);
    if (value === undefined) throw new TypeError(`Not base64: ${JSON.stringify(letter)}`);
    bits = (bits << 6) | value;
    count += 6;
    if (count >= 8) {
      count -= 8;
      bytes[at++] = (bits >> count) & 255;
    }
  }
  return bytes;
}

/** A value as the host wire carries it: bytes become {bytes: base64}. */
export function wired(value: unknown): unknown {
  return value instanceof Uint8Array ? { bytes: toBase64(value) } : value;
}

/** A value from the host wire: {bytes: base64} becomes bytes again. */
export function unwired(value: unknown): unknown {
  if (value !== null && typeof value === "object" && "bytes" in value) {
    const bytes = (value as { bytes: unknown }).bytes;
    if (typeof bytes === "string") return fromBase64(bytes);
  }
  return value;
}
