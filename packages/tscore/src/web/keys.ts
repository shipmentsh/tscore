// Key formats for crypto.subtle. A key is kept as a JWK, the form every host reads, and raw, SPKI and PKCS#8 keys are
// turned into one here, and back, with just enough DER for the key types tscore supports.
import { fromBase64, toBase64 } from "../bytes.ts";

export type JsonWebKey = {
  kty?: string;
  crv?: string;
  k?: string;
  x?: string;
  y?: string;
  d?: string;
  n?: string;
  e?: string;
  p?: string;
  q?: string;
  dp?: string;
  dq?: string;
  qi?: string;
  alg?: string;
  use?: string;
  key_ops?: string[];
  ext?: boolean;
};

export class SubtleError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

export const dataError = (message: string): SubtleError => new SubtleError("DataError", message);
export const notSupported = (message: string): SubtleError =>
  new SubtleError("NotSupportedError", message);

export function toBase64url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  return fromBase64(text.replace(/-/g, "+").replace(/_/g, "/"));
}

/** A JWK member's bytes, or a DataError naming it. */
export function member(jwk: JsonWebKey, name: keyof JsonWebKey): Uint8Array<ArrayBuffer> {
  const value = jwk[name];
  if (typeof value !== "string") throw dataError(`The JWK has no ${name}`);
  return fromBase64url(value);
}

/** The members that hold the key itself, from an app's JWK or a host's answer, read one by one. */
export function material(value: unknown): JsonWebKey {
  if (typeof value !== "object" || value === null) throw dataError("A JWK is an object");
  const text = (name: string): string | undefined => {
    const member = Reflect.get(value, name);
    return typeof member === "string" ? member : undefined;
  };
  return {
    kty: text("kty"),
    crv: text("crv"),
    k: text("k"),
    x: text("x"),
    y: text("y"),
    d: text("d"),
    n: text("n"),
    e: text("e"),
    p: text("p"),
    q: text("q"),
    dp: text("dp"),
    dq: text("dq"),
    qi: text("qi"),
    alg: undefined,
    use: undefined,
    key_ops: undefined,
    ext: undefined,
  };
}

/** The public half of a private EC, OKP or RSA key. */
export function publicOf(jwk: JsonWebKey): JsonWebKey {
  return jwk.kty === "RSA"
    ? { kty: "RSA", n: jwk.n, e: jwk.e }
    : { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}

const hex = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
};

const ecKey = hex("2a8648ce3d0201");
const rsaKey = hex("2a864886f70d010101");
/** Each curve's object identifier and its coordinate size in bytes. */
const curves: { crv: string; oid: Uint8Array; size: number }[] = [
  { crv: "P-256", oid: hex("2a8648ce3d030107"), size: 32 },
  { crv: "P-384", oid: hex("2b81040022"), size: 48 },
  { crv: "Ed25519", oid: hex("2b6570"), size: 32 },
  { crv: "X25519", oid: hex("2b656e"), size: 32 },
];

export function curveSize(crv: string | undefined): number {
  const curve = curves.find((each) => each.crv === crv);
  if (curve === undefined) throw notSupported(`The curve ${String(crv)} isn't supported`);
  return curve.size;
}

// DER

type Node = { tag: number; body: Uint8Array };

function parse(bytes: Uint8Array): Node[] {
  const out: Node[] = [];
  let at = 0;
  while (at < bytes.length) {
    const tag = bytes[at]!;
    let length = bytes[at + 1] ?? 0;
    at += 2;
    if (length > 127) {
      const count = length - 128;
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + (bytes[at + i] ?? 0);
      at += count;
    }
    if (at + length > bytes.length) throw dataError("The key's DER is cut short");
    out.push({ tag, body: bytes.subarray(at, at + length) });
    at += length;
  }
  return out;
}

/** The one element of a DER value, which must have the tag. */
function only(bytes: Uint8Array, tag: number): Uint8Array {
  const nodes = parse(bytes);
  if (nodes.length !== 1 || nodes[0]!.tag !== tag)
    throw dataError("The key's DER isn't as expected");
  return nodes[0]!.body;
}

function at(nodes: Node[], index: number, tag: number): Uint8Array {
  const node = nodes[index];
  if (node === undefined || node.tag !== tag) throw dataError("The key's DER isn't as expected");
  return node.body;
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function tlv(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const body = join(parts);
  const size = body.length;
  const length =
    size < 128
      ? [size]
      : size < 256
        ? [0x81, size]
        : size < 65536
          ? [0x82, size >> 8, size & 255]
          : [0x83, size >> 16, (size >> 8) & 255, size & 255];
  return join([new Uint8Array([tag, ...length]), body]);
}

const sequence = (...parts: Uint8Array[]): Uint8Array => tlv(0x30, ...parts);
const oid = (id: Uint8Array): Uint8Array => tlv(0x06, id);
const octets = (body: Uint8Array): Uint8Array => tlv(0x04, body);
const bits = (body: Uint8Array): Uint8Array => tlv(0x03, new Uint8Array([0]), body);
const nothing = new Uint8Array([0x05, 0]);

/** An unsigned big-endian number as a DER INTEGER. */
function integer(value: Uint8Array): Uint8Array {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) start++;
  const trimmed = value.subarray(start);
  return tlv(0x02, (trimmed[0] ?? 0) > 127 ? new Uint8Array([0]) : new Uint8Array(0), trimmed);
}

/** A DER INTEGER's value without its sign byte, as JWK members hold numbers. */
function unsigned(body: Uint8Array): Uint8Array {
  let start = 0;
  while (start < body.length - 1 && body[start] === 0) start++;
  return body.subarray(start);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** Left-pads a number to a coordinate's size. */
function padded(value: Uint8Array, size: number): Uint8Array {
  if (value.length > size) throw dataError("A coordinate is too long for its curve");
  const out = new Uint8Array(size);
  out.set(value, size - value.length);
  return out;
}

// raw

/** An uncompressed EC point (04 x y), or an OKP key's 32 bytes, as a public JWK. */
export function fromRaw(kty: "EC" | "OKP", crv: string, raw: Uint8Array): JsonWebKey {
  const size = curveSize(crv);
  if (kty === "OKP") {
    if (raw.length !== size) throw dataError(`A raw ${crv} key is ${size} bytes`);
    return { kty, crv, x: toBase64url(raw) };
  }
  if (raw.length !== 1 + size * 2 || raw[0] !== 4)
    throw dataError("A raw EC key must be an uncompressed point");
  return {
    kty,
    crv,
    x: toBase64url(raw.subarray(1, 1 + size)),
    y: toBase64url(raw.subarray(1 + size)),
  };
}

export function toRaw(jwk: JsonWebKey): Uint8Array {
  if (jwk.kty === "oct") return member(jwk, "k");
  if (jwk.kty === "OKP") return member(jwk, "x");
  if (jwk.kty === "EC") {
    const size = curveSize(jwk.crv);
    return join([
      new Uint8Array([4]),
      padded(member(jwk, "x"), size),
      padded(member(jwk, "y"), size),
    ]);
  }
  throw notSupported(`A ${String(jwk.kty)} key has no raw form`);
}

// SPKI

export function fromSpki(der: Uint8Array): JsonWebKey {
  const [algorithm, key] = parse(only(der, 0x30));
  if (algorithm?.tag !== 0x30 || key?.tag !== 0x03) throw dataError("Not an SPKI key");
  const ids = parse(algorithm.body);
  const id = at(ids, 0, 0x06);
  const point = key.body.subarray(1);
  if (same(id, rsaKey)) {
    const [n, e] = parse(only(point, 0x30));
    if (n?.tag !== 2 || e?.tag !== 2) throw dataError("Not an RSA public key");
    return { kty: "RSA", n: toBase64url(unsigned(n.body)), e: toBase64url(unsigned(e.body)) };
  }
  if (same(id, ecKey)) return fromRaw("EC", curveOf(at(ids, 1, 0x06)), point);
  return fromRaw("OKP", curveOf(id), point);
}

export function toSpki(jwk: JsonWebKey): Uint8Array {
  if (jwk.kty === "RSA")
    return sequence(
      sequence(oid(rsaKey), nothing),
      bits(sequence(integer(member(jwk, "n")), integer(member(jwk, "e")))),
    );
  return sequence(algorithmOf(jwk), bits(toRaw(jwk)));
}

// PKCS#8

export function fromPkcs8(der: Uint8Array): JsonWebKey {
  const outer = parse(only(der, 0x30));
  const ids = parse(at(outer, 1, 0x30));
  const id = at(ids, 0, 0x06);
  const inner = at(outer, 2, 0x04);
  if (same(id, rsaKey)) {
    const values = parse(only(inner, 0x30)).map((node) => toBase64url(unsigned(node.body)));
    const [, n, e, d, p, q, dp, dq, qi] = values;
    if (qi === undefined) throw dataError("Not an RSA private key");
    return { kty: "RSA", n, e, d, p, q, dp, dq, qi };
  }
  if (same(id, ecKey)) {
    const crv = curveOf(at(ids, 1, 0x06));
    const fields = parse(only(inner, 0x30));
    const d = toBase64url(padded(at(fields, 1, 0x04), curveSize(crv)));
    const point = fields.find((field) => field.tag === 0xa1);
    const pub = point === undefined ? null : fromRaw("EC", crv, only(point.body, 0x03).subarray(1));
    return { kty: "EC", crv, x: pub?.x, y: pub?.y, d };
  }
  const crv = curveOf(id);
  const pub = outer.find((field) => field.tag === 0x81);
  const x = pub === undefined ? undefined : toBase64url(pub.body.subarray(1));
  return { kty: "OKP", crv, x, d: toBase64url(only(inner, 0x04)) };
}

export function toPkcs8(jwk: JsonWebKey): Uint8Array {
  const version = integer(new Uint8Array([0]));
  if (jwk.kty === "RSA") {
    const values = (["n", "e", "d", "p", "q", "dp", "dq", "qi"] as const).map((name) =>
      integer(member(jwk, name)),
    );
    return sequence(version, sequence(oid(rsaKey), nothing), octets(sequence(version, ...values)));
  }
  if (jwk.kty === "OKP")
    return sequence(version, algorithmOf(jwk), octets(octets(member(jwk, "d"))));
  const pub = jwk.x !== undefined && jwk.y !== undefined ? [tlv(0xa1, bits(toRaw(jwk)))] : [];
  const d = padded(member(jwk, "d"), curveSize(jwk.crv));
  return sequence(
    version,
    algorithmOf(jwk),
    octets(sequence(integer(new Uint8Array([1])), octets(d), ...pub)),
  );
}

function curveOf(id: Uint8Array): string {
  const curve = curves.find((each) => same(each.oid, id));
  if (curve === undefined) throw notSupported("The key's curve or type isn't supported");
  return curve.crv;
}

function algorithmOf(jwk: JsonWebKey): Uint8Array {
  const curve = curves.find((each) => each.crv === jwk.crv);
  if (curve === undefined) throw notSupported(`The curve ${String(jwk.crv)} isn't supported`);
  return jwk.kty === "EC" ? sequence(oid(ecKey), oid(curve.oid)) : sequence(oid(curve.oid));
}
