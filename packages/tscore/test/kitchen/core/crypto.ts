import { SignJWT } from "jose/jwt/sign";
import { jwtVerify } from "jose/jwt/verify";
// Known answers for crypto.subtle, the same on every host. Each check says "ok" or what it got instead.
import { generateKeyPair } from "jose/key/generate/keypair";

const alice = {
  kty: "EC",
  crv: "P-256",
  x: "dNOHabGbiRwFiby9WsQ3UgsRQWQjQPrsc7GllsiKLVY",
  y: "c5hrGCX0G1f9dZz_w7m4n0w8hb-ND3O0t1z_PixXMj8",
  d: "EI8t5SKa4KFkxn8eYn_sXaLdVvMQ0Foaxoj6uOE2AMk",
};
const bob = {
  kty: "EC",
  crv: "P-256",
  x: "6iDCZnir17AWZwmzyahYszS2MglDpAbxck-PSotETxA",
  y: "BpiSx2Ycw4BglOrfRbupVoc7L__ZEUE4rGNZxknOfiA",
  d: "iCwsR8zqhi_7NdHJm7m8qF0lslSdmndOkt-hPDnOR-Y",
};
const rsa = {
  kty: "RSA",
  d: "KxH0RSsnAqso2hsDfBmDYFCCyr_lmbvq4MU81sinqxeHUa4UQGBByv-2DWJJjF-q0JZ2Nsg-TAY74dIxiq-g9y4L3hcR3skQ4TCdIKQVf9f6h4Q3r_HpjQPoyw7N7wC-uI_p0_TF1MSmNCAWX157o6HpHHOipk6bzc34EDDmwseMxMtsdvhGnOD-OL-SFXy06DgIpT6gh8EeXULpHY1ENAQmP1VdHhGZLnSQwyNgF1J_NbAzOCVG83z33VYMUIvkwtJurih3zgFt59BxfT47-SbGEUhhLCLzgjDW8SGH7SxFZQ8EM4Z9FEcBoPhSMI7CvVDbWL7Ic5asCbU2HKQ1WQ",
  n: "40rZ7F-25itE6bKzC48rOAV3A90mIihilxz9nUeLhpZwZu8RwLxfxyLqfxT6foXXGMdQBfzL0OhxAczVT6P40ofrWPvxgWCTJd93pMmWTN5-lyWZVdqrAHp8ALaT8_RuCzd-6ZmN7ErpIRi7SZq743tIJrp8jxEA8PkONiRUx18mvI0bzIIT0Ph_qCKGlqJcQj0Gq3IIyODe8PU-lGCZabKHRZvKxuSco0ttpnXdxnzpXx-l3wEB0xHgza0rBFYmjEQztQ1Js9froNu03yXvR7V7XKvVqvxSKpz54DbU2Jr2W5PJR-IPW6UHaN8l90RuV4mS4pEu5qrualPbq7iMjQ",
  e: "AQAB",
  p: "_xYb7hnqvk7j8WrfP22rXR7ff_hzkwlrkLLi2ruTVthgKUtFzYG_9An9UvDI5ZmoEVLnSHd8DlIMs6YrCjSNi-zdYfPwHX8PlQiiPirYifmvK1boHObP6BhM9I3uUwir7OaHiX9_Fc0CjDKPzx0pFx4nMPWNb4psX1NYu004iKU",
  q: "5BtB86ADUuhWxqeioaYrEImzFluF8JLaBJtK_lGPnSEgw7AKcKiGIcBWdsciBB88FAE-vdxEScs40UWA42KaO0yTZveEMR416JqJTkQgbqE7rCvJwzeenjYxwbfry2JwPnmJ0wB6gOiGf-7oxBKTH1vRZ_gCcIpMcz4kdMAZx8k",
  dp: "ksHcldMxXAY1XGrZQDvPcIbXnV-K1th_m0NgAuoSLc_VG0zkPwTcNAIfTb2cR4RsznK8_9NGe1K3XhBHCNsNaKiBAd7_kWjNxTevaEbsSA1vu2aHqkEc8nIwrC6QJBOEHorPBctliVxmj9RzKnyjbFp7v842birciMeB8FjQIsU",
  dq: "KThvw5m_4ASSYdW7QuDnWVa44Spq2t1-vmRdufV9MVTiOdqfGFqr2n-KYG59zCbk0WykLOUYBgnOW6rmrrCL1HlzDaFe5w1hioYal-Uhwzwpr2Q-UqPDay258hrNZnSEehW2fUXR3WennojK0VvV8E3EWrhroHCtfgnVxq9MOVk",
  qi: "a1se6el5In3m5xazQgTE854B9md21WkVkrGu8uFqx0MVEVIDnLX_vAGkI7GXw96vsFGvtKPlCmE97xwCdYJRRO3vzbdodm655OEoK7dm0KzXIQZACoVcWHfFoOA25LvxgubpEOHkuA-LOcP9Nk2evu3hDGKDQVmLSfq9DOomeas",
};

const expected = {
  sha: [
    "a9993e364706816aba3e25717850c26c9cd0d89d",
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
    "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
  ],
  hmac: "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0c2NvcmUiLCJpYXQiOjE3MDAwMDAwMDB9.AtbG6UW_ClHO_Nc0QdOszHvklOfGtM8qNmnvxHZs5H4",
  gcm: "670fca300006304805da83ff067c8cef5d75f00e54",
  pbkdf2: "632c2812e46d4604102ba7618e9d6d7d2f8128f6266b4a03264d2a0460b7dcb3",
  // RFC 5869, test case 1.
  hkdf: "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
  ecdsa:
    "18cf763915a62cd13e21dcda5ef253655665469db358ca38d1de0a8e3f52680345ccd8f71e42f696841c68e682cdedbcebd2ce8a465ef52eb78de85fadd757ba",
  ecdh: "8318ec1415bb57eea3e991711285900165e7b7b9a8bb438d69bf5633b8d8c644",
  spki: "3059301306072a8648ce3d020106082a8648ce3d0301070342000474d38769b19b891c0589bcbd5ac437520b1141642340faec73b1a596c88a2d5673986b1825f41b57fd759cffc3b9b89f4c3c85bf8d0f73b4b75cff3e2c57323f",
  pkcs8:
    "308187020100301306072a8648ce3d020106082a8648ce3d030107046d306b0201010420108f2de5229ae0a164c67f1e627fec5da2dd56f310d05a1ac688fab8e13600c9a1440342000474d38769b19b891c0589bcbd5ac437520b1141642340faec73b1a596c88a2d5673986b1825f41b57fd759cffc3b9b89f4c3c85bf8d0f73b4b75cff3e2c57323f",
  rsa: "b1b789838ef7c751b4e922f3be4787a82a59c29e2d658c03f5a3fe1b6f8194261f92065d7709d1129ba4e7c350da2db855dae5963988e909c137736903c61f5d39e9f6c648096f232690acc782f65ad48623ef8ec254fa8894576f94213670139f080d4bea43ea564a25bd3de2e2ea53fb4215c2bb1346c05c6828c5626ac4ada4949eda5818b83c154549bffd637afaa68f9c8010edc39cc8f034949bc29a1ddca04494411dbfbc980094c48e790c1f975a2daaff4bc275cf447505522365a98ff86373980798d36ee95690115734288917afa2409f9fc40685d460eda5d447eb510868a22f1a0e1e9d305b5e188238209441fd5724067b7cb6370e60ee03cf",
  // RFC 8032, test 1.
  ed25519Seed: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
  ed25519Public: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
  ed25519:
    "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
  // RFC 7748, section 6.1.
  x25519Private: "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
  x25519Public: "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f",
  x25519: "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742",
};

const text = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);
const hex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (value: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array((value.match(/../g) ?? []).map((pair) => parseInt(pair, 16)));
const same = (got: string, want: string): string => (got === want ? "ok" : got);

/** Runs a check, answering with its name and how each part went, or the error that stopped it. */
async function check(name: string, run: () => Promise<string[]>): Promise<string> {
  try {
    return `${name} ${(await run()).join(" ")}`;
  } catch (error) {
    return `${name} ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
  }
}

async function failure(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return "passed";
  } catch (error) {
    return error instanceof Error ? error.name : String(error);
  }
}

export async function checkCrypto(): Promise<string> {
  const { subtle } = crypto;
  const quote = text("tscore");
  const parts = [
    await check("sha", async () => {
      const names = ["SHA-1", "SHA-256", "SHA-384", "SHA-512"];
      const got = await Promise.all(
        names.map(async (name) => hex(await subtle.digest(name, text("abc")))),
      );
      return got.map((value, i) => same(value, expected.sha[i]!));
    }),
    await check("hmac", async () => {
      const key = await subtle.importKey(
        "raw",
        text("key"),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"],
      );
      const data = text("The quick brown fox jumps over the lazy dog");
      const mac = await subtle.sign("HMAC", key, data);
      const made = await subtle.generateKey({ name: "HMAC", hash: "SHA-512" }, true, ["sign"]);
      const raw = await subtle.exportKey("raw", made);
      return [
        same(hex(mac), expected.hmac),
        String(await subtle.verify("HMAC", key, mac, data)),
        String(await subtle.verify("HMAC", key, mac, text("other"))),
        String(raw.byteLength),
      ];
    }),
    await check("gcm", async () => {
      const raw = new Uint8Array(32).map((_, i) => i);
      const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
      const params = {
        name: "AES-GCM",
        iv: new Uint8Array(12).fill(7),
        additionalData: text("aad"),
      };
      const sealed = await subtle.encrypt(params, key, text("hello"));
      const opened = new TextDecoder().decode(await subtle.decrypt(params, key, sealed));
      const tampered = new Uint8Array(sealed.slice(0));
      tampered[0] = tampered[0]! ^ 1;
      return [
        same(hex(sealed), expected.gcm),
        opened,
        await failure(() => subtle.decrypt(params, key, tampered)),
      ];
    }),
    await check("pbkdf2", async () => {
      const key = await subtle.importKey("raw", text("password"), "PBKDF2", false, ["deriveBits"]);
      const params = { name: "PBKDF2", hash: "SHA-256", salt: text("salt"), iterations: 1000 };
      return [same(hex(await subtle.deriveBits(params, key, 256)), expected.pbkdf2)];
    }),
    await check("hkdf", async () => {
      const key = await subtle.importKey("raw", new Uint8Array(22).fill(11), "HKDF", false, [
        "deriveBits",
        "deriveKey",
      ]);
      const params = {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(13).map((_, i) => i),
        info: new Uint8Array(10).map((_, i) => 0xf0 + i),
      };
      const aes = await subtle.deriveKey(params, key, { name: "AES-GCM", length: 256 }, false, [
        "encrypt",
      ]);
      return [
        same(hex(await subtle.deriveBits(params, key, 336)), expected.hkdf),
        String(aes.algorithm.name),
      ];
    }),
    await check("ecdsa", async () => {
      const algorithm = { name: "ECDSA", namedCurve: "P-256" };
      const signer = await subtle.importKey("jwk", alice, algorithm, true, ["sign"]);
      const checker = await subtle.importKey("spki", fromHex(expected.spki), algorithm, true, [
        "verify",
      ]);
      const params = { name: "ECDSA", hash: "SHA-256" };
      const signature = await subtle.sign(params, signer, quote);
      const pair = await subtle.generateKey(algorithm, true, ["sign", "verify"]);
      const fresh = await subtle.sign(params, pair.privateKey, quote);
      return [
        String(await subtle.verify(params, checker, fromHex(expected.ecdsa), quote)),
        String(await subtle.verify(params, checker, signature, quote)),
        String(await subtle.verify(params, checker, signature, text("other"))),
        String(await subtle.verify(params, pair.publicKey, fresh, quote)),
        same(hex(await subtle.exportKey("spki", checker)), expected.spki),
        same(hex(await subtle.exportKey("pkcs8", signer)), expected.pkcs8),
      ];
    }),
    await check("ecdh", async () => {
      const algorithm = { name: "ECDH", namedCurve: "P-256" };
      const own = await subtle.importKey("jwk", alice, algorithm, false, ["deriveBits"]);
      const theirs = await subtle.importKey("jwk", bob, algorithm, false, ["deriveBits"]);
      const ownPublic = { kty: "EC", crv: "P-256", x: alice.x, y: alice.y };
      const theirPublic = { kty: "EC", crv: "P-256", x: bob.x, y: bob.y };
      const toMe = await subtle.importKey("jwk", ownPublic, algorithm, true, []);
      const toThem = await subtle.importKey("jwk", theirPublic, algorithm, true, []);
      const pair = await subtle.generateKey(algorithm, false, ["deriveBits"]);
      const mine = await subtle.deriveBits({ name: "ECDH", public: pair.publicKey }, theirs, 256);
      const back = await subtle.deriveBits({ name: "ECDH", public: toThem }, pair.privateKey, 256);
      return [
        same(
          hex(await subtle.deriveBits({ name: "ECDH", public: toThem }, own, 256)),
          expected.ecdh,
        ),
        same(
          hex(await subtle.deriveBits({ name: "ECDH", public: toMe }, theirs, null)),
          expected.ecdh,
        ),
        String(hex(mine) === hex(back)),
      ];
    }),
    await check("ed25519", async () => {
      const pkcs8 = fromHex(`302e020100300506032b657004220420${expected.ed25519Seed}`);
      const signer = await subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
      const checker = await subtle.importKey(
        "raw",
        fromHex(expected.ed25519Public),
        "Ed25519",
        true,
        ["verify"],
      );
      const signature = await subtle.sign("Ed25519", signer, new Uint8Array(0));
      const pair = await subtle.generateKey("Ed25519", true, ["sign", "verify"]);
      const fresh = await subtle.sign("Ed25519", pair.privateKey, quote);
      // RFC 8032's signature must verify, but a host may sign with fresh randomness as CryptoKit does.
      const known = fromHex(expected.ed25519);
      return [
        (await subtle.verify("Ed25519", checker, known, new Uint8Array(0))) ? "ok" : "bad",
        String(await subtle.verify("Ed25519", checker, signature, new Uint8Array(0))),
        String(await subtle.verify("Ed25519", pair.publicKey, fresh, quote)),
        same(hex(await subtle.exportKey("pkcs8", signer)), hex(pkcs8.buffer)),
      ];
    }),
    await check("x25519", async () => {
      const pkcs8 = fromHex(`302e020100300506032b656e04220420${expected.x25519Private}`);
      const own = await subtle.importKey("pkcs8", pkcs8, "X25519", false, ["deriveBits"]);
      const other = await subtle.importKey(
        "raw",
        fromHex(expected.x25519Public),
        "X25519",
        true,
        [],
      );
      return [
        same(
          hex(await subtle.deriveBits({ name: "X25519", public: other }, own, 256)),
          expected.x25519,
        ),
      ];
    }),
    await check("rsa", async () => {
      const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
      const signer = await subtle.importKey("jwk", rsa, algorithm, true, ["sign"]);
      const pub = await subtle.importKey(
        "jwk",
        { kty: "RSA", n: rsa.n, e: rsa.e },
        algorithm,
        true,
        ["verify"],
      );
      const spki = await subtle.exportKey("spki", pub);
      const checker = await subtle.importKey("spki", spki, algorithm, false, ["verify"]);
      const pss = { name: "RSA-PSS", hash: "SHA-256" };
      const pkcs8 = await subtle.exportKey("pkcs8", signer);
      const pssSigner = await subtle.importKey("pkcs8", pkcs8, pss, false, ["sign"]);
      const pssChecker = await subtle.importKey("spki", spki, pss, false, ["verify"]);
      const salted = await subtle.sign({ name: "RSA-PSS", saltLength: 32 }, pssSigner, quote);
      return [
        same(hex(await subtle.sign(algorithm, signer, quote)), expected.rsa),
        String(await subtle.verify(algorithm, checker, fromHex(expected.rsa), quote)),
        String(await subtle.verify({ name: "RSA-PSS", saltLength: 32 }, pssChecker, salted, quote)),
        String(pub.algorithm.name === "RSASSA-PKCS1-v1_5"),
      ];
    }),
    // jose, the JWT package, on top of crypto.subtle: a known HS256 token, and an ES256 one signed and verified.
    await check("jose", async () => {
      const secret = text("a secret for tscore's kitchen check");
      const token = await new SignJWT({ sub: "tscore" })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt(1700000000)
        .sign(secret);
      const { payload } = await jwtVerify(token, secret);
      // jose's importJWK deletes a key's fields, which scriptc can't compile yet, so jose makes the pair.
      const { privateKey, publicKey } = await generateKeyPair("ES256");
      const signed = await new SignJWT({ sub: "tscore" })
        .setProtectedHeader({ alg: "ES256" })
        .sign(privateKey);
      const verified = await jwtVerify(signed, publicKey);
      return [
        same(token, expected.jwt),
        String(payload.sub === "tscore"),
        String(verified.payload.sub === "tscore"),
      ];
    }),
  ];
  return parts.join(" | ");
}
