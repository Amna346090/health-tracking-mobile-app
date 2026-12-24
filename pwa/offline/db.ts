import { Platform } from 'react-native';

// This feature is web-only (IndexedDB doesn't exist on native, and the PWA is the only
// target that needs offline support) — every function here degrades to a harmless no-op
// off the web so the rest of the app never has to branch on Platform itself.
export const OFFLINE_SUPPORTED = Platform.OS === 'web' && typeof indexedDB !== 'undefined';

// Every account gets its own database, so two people signing in on the same phone never see (or
// sync) each other's saved data. Until someone is signed in there is no database at all: reads
// come back empty and writes are dropped.
const DB_BASE_NAME = 'tandem_offline_v1';
const DB_VERSION = 1;
let activeDbName: string | null = null;

// Before accounts were separated everyone shared the database called DB_BASE_NAME. Whoever is
// already signed in when this version first runs keeps it (so nothing unsynced is lost); this
// remembers who that was, or 'none'.
const SHARED_DB_OWNER_KEY = 'ht_offline_shared_db_owner';

export const STORE_RECORDS = 'records';
export const STORE_QUEUE = 'queue';
export const STORE_META = 'meta';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (!activeDbName) return Promise.reject(new Error('No account is signed in'));
  if (!dbPromise) dbPromise = openNamed(activeDbName);
  return dbPromise;
}

function openNamed(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        const store = db.createObjectStore(STORE_RECORDS, { keyPath: 'key' });
        store.createIndex('byEntity', 'entity');
      }
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        const store = db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
        store.createIndex('byStatus', 'status');
        store.createIndex('bySeq', 'seq');
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function hasOfflineAccount(): boolean {
  return OFFLINE_SUPPORTED && activeDbName !== null;
}

/**
 * Selects the signed-in account's own database. Must run before any screen reads saved data.
 * `restoredSession` is true when the app opened with someone already signed in, as opposed to
 * a fresh login. Only ever called once per page load: signing out reloads the page.
 */
export async function openOfflineAccount(userId: number, restoredSession: boolean): Promise<void> {
  if (!OFFLINE_SUPPORTED) return;
  let sharedOwner = localStorage.getItem(SHARED_DB_OWNER_KEY);
  if (sharedOwner === null) {
    sharedOwner = restoredSession ? String(userId) : 'none';
    localStorage.setItem(SHARED_DB_OWNER_KEY, sharedOwner);
    // Nobody can tell whose data the old shared database holds, so don't leave it lying around.
    if (!restoredSession) await openNamed(DB_BASE_NAME).then(clearIfFullySynced).catch(() => {});
  }
  dbPromise = null;
  activeDbName = sharedOwner === String(userId) ? DB_BASE_NAME : `${DB_BASE_NAME}_user_${userId}`;
}

/**
 * Called on sign-out. Removes this account's saved data from the phone, unless some changes
 * haven't reached the server yet: those stay in the account's own database and sync the next
 * time the same person signs in.
 */
export async function closeOfflineAccount(removeData: boolean): Promise<void> {
  if (!hasOfflineAccount()) return;
  try {
    if (removeData) await clearIfFullySynced(await openDatabase());
  } finally {
    activeDbName = null; // anything still in flight can no longer write
    dbPromise = null;
  }
}

function clearIfFullySynced(db: IDBDatabase): Promise<void> {
  const tx = db.transaction([STORE_RECORDS, STORE_QUEUE, STORE_META], 'readwrite');
  const count = tx.objectStore(STORE_QUEUE).count();
  count.onsuccess = () => {
    if (count.result > 0) return;
    tx.objectStore(STORE_RECORDS).clear();
    tx.objectStore(STORE_META).clear();
  };
  return wrapTx(tx);
}

function wrapRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function wrapTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** Runs `fn` inside a transaction over `storeNames`, resolving with fn's return value once the tx commits. */
export async function runTx<T>(
  storeNames: string[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => T | Promise<T>,
): Promise<T> {
  if (!OFFLINE_SUPPORTED) throw new Error('IndexedDB not supported on this platform');
  const db = await openDatabase();
  const tx = db.transaction(storeNames, mode);
  const resultPromise = Promise.resolve(fn(tx));
  const [result] = await Promise.all([resultPromise, wrapTx(tx)]);
  return result;
}

export async function getAll<T>(storeName: string): Promise<T[]> {
  if (!hasOfflineAccount()) return [];
  return runTx([storeName], 'readonly', (tx) => wrapRequest(tx.objectStore(storeName).getAll() as IDBRequest<T[]>));
}

export async function getAllFromIndex<T>(storeName: string, indexName: string, key: string): Promise<T[]> {
  if (!hasOfflineAccount()) return [];
  return runTx([storeName], 'readonly', (tx) =>
    wrapRequest(tx.objectStore(storeName).index(indexName).getAll(key) as IDBRequest<T[]>));
}

export async function getOne<T>(storeName: string, key: string): Promise<T | undefined> {
  if (!hasOfflineAccount()) return undefined;
  return runTx([storeName], 'readonly', (tx) => wrapRequest(tx.objectStore(storeName).get(key) as IDBRequest<T | undefined>));
}

export async function putOne<T>(storeName: string, value: T): Promise<void> {
  if (!hasOfflineAccount()) return;
  await runTx([storeName], 'readwrite', (tx) => wrapRequest(tx.objectStore(storeName).put(value)));
}

export async function putMany<T>(storeName: string, values: T[]): Promise<void> {
  if (!hasOfflineAccount()) return;
  await runTx([storeName], 'readwrite', (tx) => {
    const store = tx.objectStore(storeName);
    for (const v of values) store.put(v);
  });
}

export async function deleteOne(storeName: string, key: string): Promise<void> {
  if (!hasOfflineAccount()) return;
  await runTx([storeName], 'readwrite', (tx) => wrapRequest(tx.objectStore(storeName).delete(key)));
}

export async function deleteMany(storeName: string, keys: string[]): Promise<void> {
  if (!hasOfflineAccount()) return;
  await runTx([storeName], 'readwrite', (tx) => {
    const store = tx.objectStore(storeName);
    for (const k of keys) store.delete(k);
  });
}
