// Secrets on the web: AES-GCM values under a key the page can use but never read out, both in IndexedDB. It keeps them
// unreadable at rest, not from a script running on the page.
import { add, get, put, remove } from "./idb.ts";

type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };

let key: Promise<CryptoKey> | null = null;

function secretsKey(): Promise<CryptoKey> {
  key ??= (async () => {
    const kept = await get("keys", "secrets");
    if (kept instanceof CryptoKey) return kept;
    const made = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    return (await add("keys", "secrets", made)) as CryptoKey;
  })().catch((error: unknown) => {
    key = null;
    throw error;
  });
  return key;
}

export async function getSecret(name: string): Promise<string | null> {
  const sealed = (await get("secrets", name)) as Sealed | undefined;
  if (sealed === undefined) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.iv },
      await secretsKey(),
      sealed.data,
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

export async function setSecret(name: string, value: string): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await secretsKey(),
    new TextEncoder().encode(value),
  );
  await put("secrets", name, { iv, data } satisfies Sealed);
}

export async function deleteSecret(name: string): Promise<void> {
  await remove("secrets", name);
}
