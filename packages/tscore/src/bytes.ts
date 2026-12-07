// Bytes on the host wire: JSON carries them as base64, written out here so a compiled core needs nothing from the
// platform for it.
const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const values = new Int8Array(128).fill(-1);
for (let i = 0; i < letters.length; i++) values[letters.charCodeAt(i)] = i;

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
  const end = text.length - (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0);
  if (end % 4 === 1 || (end < text.length && text.length % 4 !== 0))
    throw new TypeError("Not valid base64 length");
  const bytes = new Uint8Array(Math.floor((end * 3) / 4));
  let bits = 0;
  let count = 0;
  let at = 0;
  for (let i = 0; i < end; i++) {
    const code = text.charCodeAt(i);
    const value = code < 128 ? values[code]! : -1;
    if (value < 0) throw new TypeError(`Not base64: ${JSON.stringify(text[i])}`);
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
