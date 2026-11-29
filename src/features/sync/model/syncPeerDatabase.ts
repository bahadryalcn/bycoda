const STORE = "peers";

let opening: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("bycoda-library-sync", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      database.onclose = () => {
        opening = undefined;
      };
      database.onversionchange = () => {
        database.close();
        opening = undefined;
      };
      resolve(database);
    };
  }).catch((error) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

async function peerTransaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, mode, { durability: "strict" });
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Peer storage transaction aborted"));
    const request = run(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request.result);
  });
}

export function readPeerCheckpoint(machineId: string): Promise<unknown> {
  return peerTransaction("readonly", (store) => store.get(machineId));
}

export function writePeerCheckpoint(machineId: string, state: unknown): Promise<IDBValidKey> {
  return peerTransaction("readwrite", (store) => store.put(state, machineId));
}

export async function removePeerCheckpoints(keep: (machineId: string) => boolean): Promise<void> {
  await peerTransaction("readwrite", (store) => {
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const key of keys.result) {
        if (typeof key === "string" && !keep(key)) store.delete(key);
      }
    };
    return keys;
  });
}
