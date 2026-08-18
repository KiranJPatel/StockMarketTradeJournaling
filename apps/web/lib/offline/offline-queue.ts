import { CreateTradeInput } from "@stock-journal/shared";

const DB_NAME = "stock-journal-offline";
const DB_VERSION = 1;
const STORE_NAME = "queued-trades";

export interface QueuedTrade {
  /** Client-generated, doubles as the Idempotency-Key on replay — so
   * retrying a failed sync (or the browser firing 'online' twice) never
   * creates a duplicate server-side trade even before the
   * conflict-resolution matching in reconnect-sync.ts runs. */
  clientId: string;
  input: CreateTradeInput;
  queuedAt: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "clientId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function enqueueTrade(input: CreateTradeInput): Promise<QueuedTrade> {
  const entry: QueuedTrade = {
    clientId: crypto.randomUUID(),
    input,
    queuedAt: new Date().toISOString(),
  };
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).add(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return entry;
}

export async function listQueuedTrades(): Promise<QueuedTrade[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as QueuedTrade[]);
    request.onerror = () => reject(request.error);
  });
}

export async function removeQueuedTrade(clientId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(clientId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
