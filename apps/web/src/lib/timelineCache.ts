import { TimelineResponse } from "@/types/timeline";

const DB_NAME = "chronosync_timeline_cache";
const DB_VERSION = 1;
const STORE_NAME = "timelines";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    try {
      if (
        typeof window === "undefined" ||
        !("indexedDB" in window) ||
        !window.indexedDB
      ) {
        return reject(new Error("IndexedDB is not available"));
      }

      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onerror = () => {
        reject(request.error ?? new Error("Failed to open IndexedDB"));
      };

      request.onblocked = () => {
        reject(new Error("IndexedDB opening blocked"));
      };
    } catch (err) {
      reject(err);
    }
  });
}

export async function saveTimeline(
  branchId: string,
  data: TimelineResponse
): Promise<void> {
  if (typeof window === "undefined") {
    return;
  }

  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(data, branchId);

        req.onerror = () => {
          reject(req.error ?? new Error("Failed to save timeline to store"));
        };

        tx.oncomplete = () => {
          resolve();
        };

        tx.onerror = () => {
          reject(
            tx.error ?? new Error("Transaction error while saving timeline")
          );
        };

        tx.onabort = () => {
          reject(
            tx.error ?? new Error("Transaction aborted while saving timeline")
          );
        };
      } catch (txErr) {
        reject(txErr);
      }
    });
  } catch (error) {
    console.warn("Failed to save timeline to IndexedDB:", error);
  }
}

export async function loadTimeline(
  branchId: string
): Promise<TimelineResponse | null> {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const db = await openDB();
    return await new Promise<TimelineResponse | null>((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(branchId);

        req.onsuccess = () => {
          const result = (req.result as TimelineResponse) ?? null;
          resolve(result);
        };

        req.onerror = () => {
          reject(req.error ?? new Error("Failed to load timeline from store"));
        };

        tx.onerror = () => {
          reject(
            tx.error ?? new Error("Transaction error while loading timeline")
          );
        };
      } catch (txErr) {
        reject(txErr);
      }
    });
  } catch (error) {
    console.warn("Failed to load timeline from IndexedDB:", error);
    return null;
  }
}

