// The crypto.* requests, answered with the platform's own Web Crypto: the browser's, and Node's for tests and tscore dev.
import { fromBase64, toBase64 } from "../bytes.ts";
import { toPkcs8 } from "../web/keys.ts";
import { CoreError } from "./errors.ts";

export type CryptoRequest = {
  op: string;
  name?: string;
  hash?: string;
  key?: JsonWebKey;
  public?: JsonWebKey;
  data?: string;
  signature?: string;
  iv?: string;
  additionalData?: string;
  salt?: string;
  iterations?: number;
  length?: number;
  saltLength?: number;
  namedCurve?: string;
  modulusLength?: number;
  publicExponent?: string;
};

const bytes = (text: string | undefined): Uint8Array<ArrayBuffer> => fromBase64(text ?? "");
const based = (buffer: ArrayBuffer): string => toBase64(new Uint8Array(buffer));

function webSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined)
    throw new CoreError(
      "unsupported",
      "crypto.subtle isn't available here (in a browser, HTTPS or localhost is required)",
    );
  return subtle;
}

/** The answer's value, as JSON text. */
export async function answerCrypto(request: CryptoRequest): Promise<string> {
  try {
    return JSON.stringify(await run(request));
  } catch (error) {
    if (error instanceof CoreError) throw error;
    const name = error instanceof Error ? error.name : "";
    const message = error instanceof Error ? error.message : String(error);
    throw new CoreError(name === "NotSupportedError" ? "unsupported" : "failed", message);
  }
}

async function run(request: CryptoRequest): Promise<unknown> {
  const subtle = webSubtle();
  const { name = "", hash = "" } = request;
  const key = request.key ?? {};
  switch (request.op) {
    case "crypto.digest":
      return based(await subtle.digest(hash, bytes(request.data)));
    case "crypto.hmac": {
      const imported = await subtle.importKey("jwk", key, { name: "HMAC", hash }, false, ["sign"]);
      return based(await subtle.sign("HMAC", imported, bytes(request.data)));
    }
    case "crypto.encrypt":
    case "crypto.decrypt": {
      const usage = request.op === "crypto.encrypt" ? "encrypt" : "decrypt";
      const imported = await subtle.importKey("jwk", key, "AES-GCM", false, [usage]);
      const params = {
        name: "AES-GCM",
        iv: bytes(request.iv),
        ...(request.additionalData === undefined
          ? {}
          : { additionalData: bytes(request.additionalData) }),
      };
      const out =
        usage === "encrypt"
          ? await subtle.encrypt(params, imported, bytes(request.data))
          : await subtle.decrypt(params, imported, bytes(request.data));
      return based(out);
    }
    case "crypto.pbkdf2": {
      const password = fromBase64url(key.k ?? "");
      const imported = await subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
      const params = {
        name: "PBKDF2",
        hash,
        salt: bytes(request.salt),
        iterations: request.iterations ?? 0,
      };
      return based(await subtle.deriveBits(params, imported, request.length ?? 0));
    }
    case "crypto.generate": {
      const params =
        name === "ECDSA" || name === "ECDH"
          ? { name, namedCurve: request.namedCurve ?? "" }
          : name === "Ed25519" || name === "X25519"
            ? { name }
            : {
                name,
                hash: "SHA-256",
                modulusLength: request.modulusLength ?? 0,
                publicExponent: bytes(request.publicExponent),
              };
      const usages: KeyUsage[] =
        name === "ECDH" || name === "X25519" ? ["deriveBits"] : ["sign", "verify"];
      const pair = (await subtle.generateKey(params, true, usages)) as CryptoKeyPair;
      const { kty, crv, x, y, d, n, e, p, q, dp, dq, qi } = await subtle.exportKey(
        "jwk",
        pair.privateKey,
      );
      return { kty, crv, x, y, d, n, e, p, q, dp, dq, qi };
    }
    case "crypto.sign":
    case "crypto.verify": {
      const usage = request.op === "crypto.sign" ? "sign" : "verify";
      const curve = key.crv === undefined || name !== "ECDSA" ? {} : { namedCurve: key.crv };
      const imported = await importJwk(key, { name, hash, ...curve }, [usage]);
      const params = { name, hash, saltLength: request.saltLength ?? 0 };
      if (usage === "sign") return based(await subtle.sign(params, imported, bytes(request.data)));
      return await subtle.verify(params, imported, bytes(request.signature), bytes(request.data));
    }
    case "crypto.derive": {
      const curve = name === "ECDH" ? { namedCurve: key.crv ?? "" } : {};
      const own = await importJwk(key, { name, ...curve }, ["deriveBits"]);
      const other = await subtle.importKey(
        "jwk",
        request.public ?? {},
        { name, ...curve },
        false,
        [],
      );
      return based(await subtle.deriveBits({ name, public: other }, own, null));
    }
    default:
      throw new CoreError("invalid", `The host has no handler for ${request.op}`);
  }
}

/** A private key that came without its public half, as PKCS#8 keys may, is imported as PKCS#8: a JWK needs it. */
function importJwk(
  jwk: JsonWebKey,
  algorithm: ImportAlgorithm,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const subtle = webSubtle();
  const partial =
    jwk.d !== undefined && (jwk.x === undefined || (jwk.kty === "EC" && jwk.y === undefined));
  return partial
    ? subtle.importKey("pkcs8", new Uint8Array(toPkcs8(jwk)), algorithm, false, usages)
    : subtle.importKey("jwk", jwk, algorithm, false, usages);
}

type ImportAlgorithm = Parameters<SubtleCrypto["importKey"]>[2];

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  return fromBase64(text.replace(/-/g, "+").replace(/_/g, "/"));
}
