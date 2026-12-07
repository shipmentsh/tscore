// The tab's IndexedDB stores for kv and secrets, or maps in memory where a browser refuses IndexedDB.
export type Store = "kv" | "secrets" | "keys";

let opened: Promise<IDBDatabase | null> | null = null;
const memory = new Map<Store, Map<string, unknown>>();

function database(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    const fallback = () => {
      console.warn(
        "tscore: IndexedDB isn't available here, so kv and secrets last until the page closes",
      );
      resolve(null);
    };
    let request: IDBOpenDBRequest;
    try {
      if (typeof indexedDB === "undefined") return fallback();
      request = indexedDB.open("tscore", 1);
    } catch {
      return fallback();
    }
    request.onupgradeneeded = () => {
      for (const store of ["kv", "secrets", "keys"]) request.result.createObjectStore(store);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = fallback;
  });
  return opened;
}

function inMemory(store: Store): Map<string, unknown> {
  let values = memory.get(store);
  if (values === undefined) memory.set(store, (values = new Map()));
  return values;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB failed"));
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export async function get(store: Store, key: string): Promise<unknown> {
  const db = await database();
  if (db === null) return inMemory(store).get(key);
  return await done(db.transaction(store).objectStore(store).get(key));
}

export async function put(store: Store, key: string, value: unknown): Promise<void> {
  const db = await database();
  if (db === null) inMemory(store).set(key, value);
  else {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value, key);
    await committed(tx);
  }
}

/** Puts the value only when the key has none, and gives the value the key holds after. */
export async function add(store: Store, key: string, value: unknown): Promise<unknown> {
  const db = await database();
  if (db === null) {
    if (!inMemory(store).has(key)) inMemory(store).set(key, value);
    return inMemory(store).get(key);
  }
  try {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).add(value, key);
    await committed(tx);
    return value;
  } catch {
    return await get(store, key);
  }
}

export async function remove(store: Store, key: string): Promise<void> {
  const db = await database();
  if (db === null) inMemory(store).delete(key);
  else {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).delete(key);
    await committed(tx);
  }
}

export async function keys(store: Store): Promise<string[]> {
  const db = await database();
  const all =
    db === null
      ? [...inMemory(store).keys()]
      : await done(db.transaction(store).objectStore(store).getAllKeys());
  return all.map(String).sort();
}
