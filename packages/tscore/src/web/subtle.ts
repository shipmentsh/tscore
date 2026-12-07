// crypto.subtle: the web's API, with each operation answered by the platform's own crypto through one crypto.* request.
import { fromBase64, toBase64 } from "../bytes.ts";
import { CoreError } from "../host/errors.ts";
import { ask } from "../host/requests.ts";
import {
  SubtleError,
  curveSize,
  dataError,
  fromPkcs8,
  fromRaw,
  fromSpki,
  material,
  member,
  notSupported,
  publicOf,
  toBase64url,
  toPkcs8,
  toRaw,
  toSpki,
  type JsonWebKey,
} from "./keys.ts";

export type { JsonWebKey } from "./keys.ts";
export type BufferSource = ArrayBuffer | ArrayBufferView;
export type KeyUsage =
  | "encrypt"
  | "decrypt"
  | "sign"
  | "verify"
  | "deriveKey"
  | "deriveBits"
  | "wrapKey"
  | "unwrapKey";
export type KeyFormat = "raw" | "spki" | "pkcs8" | "jwk";
/** A name such as "SHA-256", or an object with the name and the algorithm's parameters. */
export type AlgorithmIdentifier = string | object;
export type KeyAlgorithm = {
  name: string;
  length?: number;
  hash?: { name: string };
  namedCurve?: string;
  modulusLength?: number;
  publicExponent?: Uint8Array;
};

export class CryptoKey {
  readonly type: "secret" | "public" | "private";
  readonly extractable: boolean;
  readonly algorithm: KeyAlgorithm;
  readonly usages: KeyUsage[];
  /** The key itself. Only crypto.subtle reads it. */
  readonly jwk: JsonWebKey;

  constructor(jwk: JsonWebKey, algorithm: KeyAlgorithm, extractable: boolean, usages: KeyUsage[]) {
    this.type = jwk.kty === "oct" ? "secret" : jwk.d === undefined ? "public" : "private";
    this.jwk = jwk;
    this.algorithm = algorithm;
    this.extractable = extractable;
    this.usages = usages;
  }

  get [Symbol.toStringTag](): string {
    return "CryptoKey";
  }
}

export type CryptoKeyPair = { publicKey: CryptoKey; privateKey: CryptoKey };

const names = [
  "SHA-1",
  "SHA-256",
  "SHA-384",
  "SHA-512",
  "HMAC",
  "AES-GCM",
  "PBKDF2",
  "HKDF",
  "ECDSA",
  "ECDH",
  "Ed25519",
  "X25519",
  "RSASSA-PKCS1-v1_5",
  "RSA-PSS",
];

/** The algorithm's name as the spec spells it. Names match without regard to case. */
function nameOf(given: string): string {
  const name = names.find((each) => each.toUpperCase() === given.toUpperCase());
  if (name === undefined) throw notSupported(`${given} isn't supported`);
  return name;
}

/** An algorithm's parameters, each read where it's needed, so the app's own object is never copied. */
class Params {
  readonly name: string;
  private readonly given: object | null;

  constructor(algorithm: AlgorithmIdentifier) {
    this.given = typeof algorithm === "string" ? null : algorithm;
    const name = typeof algorithm === "string" ? algorithm : this.get("name");
    if (typeof name !== "string") throw new TypeError("The algorithm needs a name");
    this.name = nameOf(name);
  }

  private get(field: string): unknown {
    return this.given === null ? undefined : Reflect.get(this.given, field);
  }

  number(field: string): number | undefined {
    const value = this.get(field);
    return typeof value === "number" ? value : undefined;
  }

  text(field: string): string | undefined {
    const value = this.get(field);
    return typeof value === "string" ? value : undefined;
  }

  bytes(field: string): Uint8Array | undefined {
    const value = this.get(field);
    if (value === undefined) return undefined;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return bytesOf(value);
    throw new TypeError(`The algorithm's ${field} must be bytes`);
  }

  key(field: string): CryptoKey | undefined {
    const value = this.get(field);
    return value instanceof CryptoKey ? value : undefined;
  }

  /** The hash it names, given as a name or as an object with one. */
  hash(): string {
    const value = this.get("hash");
    if (typeof value === "string" || (typeof value === "object" && value !== null))
      return hashOf(value);
    throw new TypeError("The algorithm needs a hash");
  }
}

function hashOf(algorithm: AlgorithmIdentifier): string {
  const { name } = new Params(algorithm);
  if (!name.startsWith("SHA-")) throw notSupported(`${name} isn't a hash`);
  return name;
}

/** A hash's block size in bits, an HMAC key's length when none is given. */
const blockBits = (hash: string): number => (hash === "SHA-384" || hash === "SHA-512" ? 1024 : 512);

function bytesOf(data: BufferSource): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

const based = (data: BufferSource | undefined): string | undefined =>
  data === undefined ? undefined : toBase64(bytesOf(data));

/** Sends a crypto.* request, turning the host's failures into the errors the web throws. */
async function request(message: Record<string, unknown>): Promise<string> {
  try {
    return await ask(JSON.stringify(message));
  } catch (error) {
    if (!(error instanceof CoreError)) throw error;
    throw new SubtleError(
      error.code === "unsupported" ? "NotSupportedError" : "OperationError",
      error.message,
    );
  }
}

async function bytesFrom(message: Record<string, unknown>): Promise<Uint8Array<ArrayBuffer>> {
  return fromBase64(JSON.parse(await request(message)) as string);
}

function usable(key: CryptoKey, name: string, usage: KeyUsage): void {
  if (key.algorithm.name !== name)
    throw new SubtleError(
      "InvalidAccessError",
      `The key is for ${key.algorithm.name}, not ${name}`,
    );
  if (!key.usages.includes(usage))
    throw new SubtleError("InvalidAccessError", `The key can't be used to ${usage}`);
}

/** Of the usages asked for, those a key of this type may have. */
function usagesFor(type: string, name: string, usages: KeyUsage[]): KeyUsage[] {
  const allowed: KeyUsage[] =
    name === "ECDH" || name === "X25519"
      ? type === "private"
        ? ["deriveKey", "deriveBits"]
        : []
      : type === "private"
        ? ["sign"]
        : type === "public"
          ? ["verify"]
          : [];
  return usages.filter((usage) => allowed.includes(usage));
}

/** What a key of this algorithm says about itself, from the algorithm it was made with and the key. */
function keyAlgorithm(given: Params, jwk: JsonWebKey): KeyAlgorithm {
  const { name } = given;
  if (name === "HMAC") {
    const hash = given.hash();
    return { name, hash: { name: hash }, length: member(jwk, "k").length * 8 };
  }
  if (name === "AES-GCM") {
    const length = member(jwk, "k").length * 8;
    if (length !== 128 && length !== 192 && length !== 256)
      throw dataError("An AES key is 128, 192 or 256 bits");
    return { name, length };
  }
  if (name === "PBKDF2" || name === "HKDF") return { name };
  if (name === "ECDSA" || name === "ECDH") {
    if (jwk.kty !== "EC") throw dataError(`${name} needs an EC key`);
    const curve = given.text("namedCurve");
    if (curve !== undefined && curve !== jwk.crv)
      throw dataError(`The key is on ${String(jwk.crv)}, not ${curve}`);
    curveSize(jwk.crv);
    return { name, namedCurve: jwk.crv };
  }
  if (name === "Ed25519" || name === "X25519") {
    if (jwk.kty !== "OKP" || jwk.crv !== name) throw dataError(`The key isn't an ${name} key`);
    return { name };
  }
  if (jwk.kty !== "RSA") throw dataError(`${name} needs an RSA key`);
  const n = member(jwk, "n");
  let start = 0;
  while (start < n.length - 1 && n[start] === 0) start++;
  const top = n[start] ?? 0;
  const modulusLength = (n.length - start) * 8 - (top === 0 ? 8 : Math.clz32(top) - 24);
  return {
    name,
    hash: { name: given.hash() },
    modulusLength,
    publicExponent: member(jwk, "e"),
  };
}

const secrets = ["HMAC", "AES-GCM", "PBKDF2", "HKDF"];

function jwkAlg(key: CryptoKey): string | undefined {
  const { name, hash, length } = key.algorithm;
  const bits = hash?.name.slice(4);
  if (name === "HMAC") return `HS${bits === "1" ? "1" : bits}`;
  if (name === "AES-GCM") return `A${length}GCM`;
  if (name === "RSASSA-PKCS1-v1_5") return `RS${bits}`;
  if (name === "RSA-PSS") return `PS${bits}`;
  return undefined;
}

async function digest(algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> {
  const hash = hashOf(algorithm);
  return (await bytesFrom({ op: "crypto.digest", hash, data: based(data) })).buffer;
}

async function generateKey(
  algorithm: AlgorithmIdentifier,
  extractable: boolean,
  usages: KeyUsage[],
): Promise<CryptoKey | CryptoKeyPair> {
  const given = new Params(algorithm);
  const { name } = given;
  if (name === "HMAC" || name === "AES-GCM") {
    const length = given.number("length") ?? (name === "HMAC" ? blockBits(given.hash()) : 0);
    if (name === "AES-GCM" ? ![128, 192, 256].includes(length) : length <= 0 || length % 8 !== 0)
      throw new SubtleError("OperationError", `${name} can't make a key of ${length} bits`);
    const jwk: JsonWebKey = {
      kty: "oct",
      k: toBase64url(globalThis.crypto.getRandomValues(new Uint8Array(length / 8))),
    };
    return new CryptoKey(jwk, keyAlgorithm(given, jwk), extractable, usages);
  }
  if (secrets.includes(name)) throw notSupported(`${name} keys are imported, not generated`);
  const jwk = material(
    JSON.parse(
      await request({
        op: "crypto.generate",
        name,
        namedCurve: given.text("namedCurve"),
        modulusLength: given.number("modulusLength"),
        publicExponent: based(given.bytes("publicExponent")),
      }),
    ),
  );
  const pub = publicOf(jwk);
  const shape = keyAlgorithm(given, jwk);
  return {
    publicKey: new CryptoKey(pub, shape, true, usagesFor("public", name, usages)),
    privateKey: new CryptoKey(jwk, shape, extractable, usagesFor("private", name, usages)),
  };
}

async function importKey(
  format: KeyFormat,
  keyData: BufferSource | object,
  algorithm: AlgorithmIdentifier,
  extractable: boolean,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const given = new Params(algorithm);
  const { name } = given;
  let jwk: JsonWebKey;
  if (format === "jwk") {
    jwk = material(keyData);
    if (secrets.includes(name) !== (jwk.kty === "oct"))
      throw dataError(`The JWK isn't a ${name} key`);
  } else {
    const bytes = bytesOf(keyData as BufferSource);
    if (format === "spki") jwk = fromSpki(bytes);
    else if (format === "pkcs8") jwk = fromPkcs8(bytes);
    else if (secrets.includes(name)) jwk = { kty: "oct", k: toBase64url(bytes) };
    else if (name === "ECDSA" || name === "ECDH")
      jwk = fromRaw("EC", given.text("namedCurve") ?? "", bytes);
    else if (name === "Ed25519" || name === "X25519") jwk = fromRaw("OKP", name, bytes);
    else throw notSupported(`${name} keys have no raw form`);
  }
  const shape = keyAlgorithm(given, jwk);
  const type = jwk.kty === "oct" ? "secret" : jwk.d === undefined ? "public" : "private";
  return new CryptoKey(
    jwk,
    shape,
    extractable,
    type === "secret" ? usages : usagesFor(type, name, usages),
  );
}

async function exportKey(format: KeyFormat, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey> {
  if (!key.extractable) throw new SubtleError("InvalidAccessError", "The key isn't extractable");
  const { jwk, type } = key;
  if (format === "jwk") {
    const { kty, crv, k, x, y, d, n, e, p, q, dp, dq, qi } = jwk;
    const alg = jwkAlg(key);
    const ops = [...key.usages];
    return {
      kty,
      crv,
      k,
      x,
      y,
      d,
      n,
      e,
      p,
      q,
      dp,
      dq,
      qi,
      alg,
      use: undefined,
      key_ops: ops,
      ext: true,
    };
  }
  const fits =
    format === "raw"
      ? type !== "private"
      : format === "spki"
        ? type === "public"
        : type === "private";
  if (!fits)
    throw new SubtleError("InvalidAccessError", `A ${type} key can't be exported as ${format}`);
  const bytes = format === "raw" ? toRaw(jwk) : format === "spki" ? toSpki(jwk) : toPkcs8(jwk);
  return new Uint8Array(bytes).buffer;
}

async function sign(
  algorithm: AlgorithmIdentifier,
  key: CryptoKey,
  data: BufferSource,
): Promise<ArrayBuffer> {
  const given = new Params(algorithm);
  const { name } = given;
  usable(key, name, "sign");
  if (name === "HMAC") return (await hmac(key, bytesOf(data))).buffer;
  return (await bytesFrom(signing("crypto.sign", given, key, data))).buffer;
}

async function verify(
  algorithm: AlgorithmIdentifier,
  key: CryptoKey,
  signature: BufferSource,
  data: BufferSource,
): Promise<boolean> {
  const given = new Params(algorithm);
  const { name } = given;
  usable(key, name, "verify");
  if (name === "HMAC") {
    const expected = await hmac(key, bytesOf(data));
    const actual = bytesOf(signature);
    let differ = expected.length ^ actual.length;
    for (let i = 0; i < expected.length; i++) differ |= expected[i]! ^ (actual[i] ?? 0);
    return differ === 0;
  }
  const message = {
    ...signing("crypto.verify", given, key, data),
    signature: based(signature),
  };
  return JSON.parse(await request(message)) as boolean;
}

function signing(
  op: string,
  given: Params,
  key: CryptoKey,
  data: BufferSource,
): Record<string, unknown> {
  const { name } = given;
  const hash = name === "ECDSA" ? given.hash() : key.algorithm.hash?.name;
  const saltLength = name === "RSA-PSS" ? (given.number("saltLength") ?? 0) : undefined;
  return { op, name, hash, saltLength, key: key.jwk, data: based(data) };
}

function hmac(key: CryptoKey, data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const hash = key.algorithm.hash?.name;
  return bytesFrom({ op: "crypto.hmac", hash, key: key.jwk, data: toBase64(data) });
}

async function encrypt(
  algorithm: AlgorithmIdentifier,
  key: CryptoKey,
  data: BufferSource,
): Promise<ArrayBuffer> {
  return (await gcm("crypto.encrypt", "encrypt", algorithm, key, data)).buffer;
}

async function decrypt(
  algorithm: AlgorithmIdentifier,
  key: CryptoKey,
  data: BufferSource,
): Promise<ArrayBuffer> {
  return (await gcm("crypto.decrypt", "decrypt", algorithm, key, data)).buffer;
}

function gcm(
  op: string,
  usage: KeyUsage,
  algorithm: AlgorithmIdentifier,
  key: CryptoKey,
  data: BufferSource,
): Promise<Uint8Array<ArrayBuffer>> {
  const given = new Params(algorithm);
  if (given.name !== "AES-GCM") throw notSupported(`${given.name} doesn't encrypt here`);
  usable(key, "AES-GCM", usage);
  if ((given.number("tagLength") ?? 128) !== 128)
    throw notSupported("AES-GCM's tag is 128 bits here");
  const iv = given.bytes("iv");
  if (iv === undefined) throw new TypeError("AES-GCM needs an iv");
  return bytesFrom({
    op,
    key: key.jwk,
    iv: based(iv),
    additionalData: based(given.bytes("additionalData")),
    data: based(data),
  });
}

async function deriveBits(
  algorithm: AlgorithmIdentifier,
  baseKey: CryptoKey,
  length?: number | null,
): Promise<ArrayBuffer> {
  return (await derive(new Params(algorithm), baseKey, length ?? null, "deriveBits")).buffer;
}

async function deriveKey(
  algorithm: AlgorithmIdentifier,
  baseKey: CryptoKey,
  derivedKeyType: AlgorithmIdentifier,
  extractable: boolean,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const type = new Params(derivedKeyType);
  if (type.name !== "HMAC" && type.name !== "AES-GCM")
    throw notSupported(`Keys for ${type.name} aren't derived here`);
  const length = type.number("length") ?? (type.name === "HMAC" ? blockBits(type.hash()) : 0);
  const bits = await derive(new Params(algorithm), baseKey, length, "deriveKey");
  return importKey("raw", bits, derivedKeyType, extractable, usages);
}

async function derive(
  given: Params,
  key: CryptoKey,
  length: number | null,
  usage: KeyUsage,
): Promise<Uint8Array<ArrayBuffer>> {
  const { name } = given;
  usable(key, name, usage);
  if (length !== null && length < 0)
    throw new SubtleError("OperationError", "A length can't be negative");
  if (length !== null && length % 8 !== 0) throw notSupported("Lengths are whole bytes here");
  if (name === "PBKDF2") {
    if (length === null) throw new SubtleError("OperationError", "PBKDF2 needs a length");
    return bytesFrom({
      op: "crypto.pbkdf2",
      hash: given.hash(),
      key: key.jwk,
      salt: based(given.bytes("salt") ?? new Uint8Array(0)),
      iterations: given.number("iterations"),
      length,
    });
  }
  if (name === "HKDF") {
    if (length === null) throw new SubtleError("OperationError", "HKDF needs a length");
    return hkdf(given, key, length / 8);
  }
  const other = given.key("public");
  if (other === undefined || other.type !== "public" || other.algorithm.name !== name)
    throw new SubtleError("InvalidAccessError", `${name} needs the other side's public key`);
  const secret = await bytesFrom({
    op: "crypto.derive",
    name,
    key: key.jwk,
    public: other.jwk,
  });
  if (length === null) return secret;
  if (length / 8 > secret.length) throw new SubtleError("OperationError", "The length is too long");
  return secret.slice(0, length / 8);
}

/** HKDF (RFC 5869) over the host's HMAC: one request for the key, then one per hash-sized block. */
async function hkdf(given: Params, key: CryptoKey, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const hash = given.hash();
  const blockSize = hash === "SHA-1" ? 20 : Number(hash.slice(4)) / 8;
  if (size > 255 * blockSize) throw new SubtleError("OperationError", "The length is too long");
  const salt = given.bytes("salt") ?? new Uint8Array(blockSize);
  const info = given.bytes("info") ?? new Uint8Array(0);
  const mac = (secret: Uint8Array, data: Uint8Array) =>
    bytesFrom({
      op: "crypto.hmac",
      hash,
      key: { kty: "oct", k: toBase64url(secret.length > 0 ? secret : new Uint8Array(blockSize)) },
      data: toBase64(data),
    });
  const pseudo = await mac(salt, member(key.jwk, "k"));
  const out = new Uint8Array(size);
  let block = new Uint8Array(0);
  for (let i = 0; i * blockSize < size; i++) {
    const input = new Uint8Array(block.length + info.length + 1);
    input.set(block);
    input.set(info, block.length);
    input[input.length - 1] = i + 1;
    block = await mac(pseudo, input);
    out.set(block.subarray(0, Math.min(blockSize, size - i * blockSize)), i * blockSize);
  }
  return out;
}

/** The web's SubtleCrypto: each method checks what it's given, then the host does the work. */
export class SubtleCrypto {
  digest(algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> {
    return digest(algorithm, data);
  }

  generateKey(
    algorithm: "Ed25519" | "X25519" | { name: "Ed25519" | "X25519" },
    extractable: boolean,
    usages: KeyUsage[],
  ): Promise<CryptoKeyPair>;
  generateKey(
    algorithm:
      | { name: string; namedCurve: string }
      | {
          name: string;
          modulusLength: number;
          publicExponent: Uint8Array;
          hash: AlgorithmIdentifier;
        },
    extractable: boolean,
    usages: KeyUsage[],
  ): Promise<CryptoKeyPair>;
  generateKey(
    algorithm: { name: string; length?: number; hash?: AlgorithmIdentifier },
    extractable: boolean,
    usages: KeyUsage[],
  ): Promise<CryptoKey>;
  generateKey(
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    usages: KeyUsage[],
  ): Promise<CryptoKey | CryptoKeyPair>;
  generateKey(
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    usages: KeyUsage[],
  ): Promise<CryptoKey | CryptoKeyPair> {
    return generateKey(algorithm, extractable, usages);
  }

  importKey(
    format: KeyFormat,
    keyData: BufferSource | object,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    usages: KeyUsage[],
  ): Promise<CryptoKey> {
    return importKey(format, keyData, algorithm, extractable, usages);
  }

  exportKey(format: "jwk", key: CryptoKey): Promise<JsonWebKey>;
  exportKey(format: "raw" | "spki" | "pkcs8", key: CryptoKey): Promise<ArrayBuffer>;
  exportKey(format: KeyFormat, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey>;
  exportKey(format: KeyFormat, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey> {
    return exportKey(format, key);
  }

  sign(algorithm: AlgorithmIdentifier, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer> {
    return sign(algorithm, key, data);
  }

  verify(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    signature: BufferSource,
    data: BufferSource,
  ): Promise<boolean> {
    return verify(algorithm, key, signature, data);
  }

  encrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer> {
    return encrypt(algorithm, key, data);
  }

  decrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer> {
    return decrypt(algorithm, key, data);
  }

  deriveBits(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    length?: number | null,
  ): Promise<ArrayBuffer> {
    return deriveBits(algorithm, baseKey, length);
  }

  deriveKey(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    derivedKeyType: AlgorithmIdentifier,
    extractable: boolean,
    usages: KeyUsage[],
  ): Promise<CryptoKey> {
    return deriveKey(algorithm, baseKey, derivedKeyType, extractable, usages);
  }
}

export const subtle = new SubtleCrypto();
