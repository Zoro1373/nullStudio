/**
 * Deletes an IndexedDB database by name, resolving even if blocked or unsupported.
 */
export function deleteIndexedDbDatabase(dbName: string): Promise<void> {
  if (typeof indexedDB === 'undefined' || !dbName) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      const req = indexedDB.deleteDatabase(dbName);
      req.onsuccess = () => done();
      req.onerror = () => done();
      req.onblocked = () => done();
      setTimeout(done, 400);
    } catch (err) {
      console.warn(`[IndexedDB] Failed to delete database "${dbName}":`, err);
      done();
    }
  });
}
